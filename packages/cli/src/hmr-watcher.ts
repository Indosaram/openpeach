/**
 * @openpeach/cli — Bun-Native HMR File Watcher & Live WebSocket Scene HMR Loop
 *
 * Uses Bun's native `fs.watch` (recursive with debounce) and `Bun.build`
 * (zero Node/npm/chokidar) to watch any arbitrary RN/Expo project directory,
 * incrementally re-bundle on `.ts/.tsx/.js/.jsx/.json` changes, re-evaluate
 * the component tree while preserving React root state where compatible,
 * compute compact `SceneDiffPacket`s via `encodeSceneDiff`, and broadcast
 * `hmr_update` / `hmr_error` messages over WebSocket.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
import type { Server, ServerWebSocket } from 'bun';
import {
  buildAccessibilityTree,
  computeLayout,
  type LayoutNode,
  type Rect,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import {
  resolveDevicePreset,
  type DevicePreset,
  type SafeAreaInsets,
} from '../../core/src/device-presets.ts';
import { bundleReactNativeApp } from '../../react-native/src/bundler.ts';
import {
  createProjectResolverPlugin,
  resolveReactNativeProject,
  type ResolvedReactNativeProject,
} from '../../react-native/src/project-resolver.ts';
import { createFabricRoot, type FabricRoot } from '../../react-native/src/fabric-renderer.ts';
import { applyReactNativeFlexLayout } from '../../react-native/src/rn-runner.ts';
import { applyDeviceToExpoBridges } from '../../react-native/src/runtime/expo-extended.ts';
import {
  encodeSceneDiff,
  encodeSceneDiffBinary,
  stripSceneCallbacks,
  type HmrErrorMessage,
  type HmrErrorPhase,
  type HmrUpdateMessage,
  type SceneDiffPacket,
  type SerializableSceneNode,
} from '../../streaming/src/protocol.ts';

const WATCHED_EXT_REGEX = /\.(tsx?|jsx?|json)$/i;
const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '.expo',
  'ios',
  'android',
  'build',
  'dist',
  '.next',
  'coverage',
  '.cache',
  '.omo',
]);

export type HmrBroadcastMessage = HmrUpdateMessage | HmrErrorMessage;

export interface HmrWatcherOptions {
  /** Arbitrary RN/Expo project directory to watch. */
  projectDir: string;
  /** Debounce window in ms for fs.watch events. Defaults to `20`. */
  debounceMs?: number;
  /**
   * Device preset (id or preset) supplying the default viewport size and the
   * `SafeAreaView` insets. Defaults to `'iphone-17-pro'`.
   */
  device?: string | DevicePreset;
  /** Logical viewport width in points. Defaults to the device preset's width. */
  width?: number;
  /** Logical viewport height in points. Defaults to the device preset's height. */
  height?: number;
  /** Platform for platform-specific extension resolution. Defaults to `'ios'`. */
  platform?: 'ios' | 'android' | 'web';
  /** Enable recursive fs.watch for live HMR updates. Defaults to `true`. */
  watch?: boolean;
  /** Optional callback invoked on every `hmr_update` or `hmr_error` broadcast. */
  onMessage?: (msg: HmrBroadcastMessage) => void;
}

export interface HmrWatcherStats {
  running: boolean;
  projectDir: string;
  projectName: string | null;
  entryPath: string | null;
  version: number;
  updateCount: number;
  errorCount: number;
  lastRebuildMs: number | null;
  p50RebuildMs: number;
  maxRebuildMs: number;
  latenciesMs: number[];
  lastError: HmrErrorMessage | null;
}

export interface HmrServerOptions extends HmrWatcherOptions {
  /** Hostname to bind. Defaults to `'127.0.0.1'`. */
  hostname?: string;
  /** Port to listen on (`0` for ephemeral OS-assigned port). Defaults to `0`. */
  port?: number;
}

export interface HmrServerHandle {
  readonly server: Server<{ clientId: string }>;
  readonly watcher: HmrWatcher;
  readonly port: number;
  readonly httpUrl: string;
  readonly wsUrl: string;
  stop: () => Promise<void>;
}

function toPosixRelative(rootDir: string, filename: string): string {
  const rel = path.isAbsolute(filename) ? path.relative(rootDir, filename) : filename;
  return rel.split(path.sep).join('/').replace(/^\.\//, '');
}

function shouldWatchRelativePath(relPosix: string): boolean {
  if (!relPosix || relPosix.startsWith('..')) return false;
  const segments = relPosix.split('/');
  for (const seg of segments) {
    if (!seg || IGNORED_SEGMENTS.has(seg)) return false;
  }
  const base = segments[segments.length - 1] ?? '';
  // Ignore temp/editor swap files
  if (base.startsWith('.#') || base.endsWith('~') || base.endsWith('.tmp') || base.endsWith('.swp')) {
    return false;
  }
  return WATCHED_EXT_REGEX.test(base);
}

function isHookMismatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('Rendered more hooks') ||
    msg.includes('Rendered fewer hooks') ||
    msg.includes('change in the order of Hooks') ||
    msg.includes('Invalid hook call')
  );
}

function computeSceneHash(scene: SerializableSceneNode | null): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(JSON.stringify(scene));
  return hasher.digest('hex').slice(0, 12);
}

/**
 * Evaluates a freshly bundled ESM app without growing Bun's module registry.
 * `import()` of a cache-busted URL registers a new module record (and keeps its
 * source alive) on every rebuild, and `require` + cache eviction still retains
 * memory per evaluation. Re-emitting the bundle as CommonJS (host modules stay
 * external, so React and the runtime remain shared instances) and running it
 * through `vm` keeps heap flat across rebuilds.
 */
async function evaluateBundleIsolated<T>(bundlePath: string): Promise<T> {
  const cjs = await Bun.build({
    entrypoints: [bundlePath],
    format: 'cjs',
    target: 'bun',
    external: ['*'],
  });
  if (!cjs.success || cjs.outputs.length === 0) {
    throw new Error(
      `HmrWatcher: failed to re-emit bundle as CommonJS:\n${cjs.logs.map((l) => l.message).join('\n')}`
    );
  }
  const code = await cjs.outputs[0]!.text();
  // Bun's CJS output is a single `(function(exports, require, module, __filename, __dirname) {...})`.
  const factory = vm.runInThisContext(code, { filename: bundlePath }) as (
    exports: unknown,
    require: NodeJS.Require,
    module: { exports: unknown },
    filename: string,
    dirname: string
  ) => void;
  const module = { exports: {} as unknown };
  factory(module.exports, createRequire(bundlePath), module, bundlePath, path.dirname(bundlePath));
  return module.exports as T;
}

function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

/**
 * Evict `dirAbs` and all nested descendant directory watchers from `dirWatchers`.
 *
 * Invariant: `dirWatchers` is always populated top-down (parent before child)
 * and evicted subtree-at-a-time (including on watcher `'error'`), so a missing
 * `dirAbs` key guarantees no descendants exist — giving O(1) early exit on
 * regular/temp file `ENOENT` events without allocating `Array.from(...)`.
 */
export function evictDirWatchersTree(
  dirWatchers: Map<string, { watcher: Pick<fs.FSWatcher, 'close'>; ino: number }>,
  dirAbs: string
): number {
  if (!dirWatchers.has(dirAbs)) return 0;
  let evicted = 0;
  const prefix = dirAbs.endsWith(path.sep) ? dirAbs : dirAbs + path.sep;
  for (const [k, entry] of dirWatchers) {
    if (k === dirAbs || k.startsWith(prefix)) {
      dirWatchers.delete(k);
      evicted += 1;
      try {
        entry.watcher.close();
      } catch {
        // ignore
      }
    }
  }
  return evicted;
}

export class HmrWatcher {
  readonly projectDir: string;
  readonly debounceMs: number;
  readonly width: number;
  readonly height: number;
  readonly platform: 'ios' | 'android' | 'web';
  readonly watchEnabled: boolean;
  readonly safeArea: SafeAreaInsets;
  readonly device: DevicePreset;

  private listeners = new Set<(msg: HmrBroadcastMessage) => void>();
  private watcher: fs.FSWatcher | null = null;
  private dirWatchers = new Map<string, { watcher: fs.FSWatcher; ino: number }>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private outDir: string | null = null;
  private running = false;

  private project: ResolvedReactNativeProject | null = null;
  private root: FabricRoot | null = null;
  private activeAppComponent: React.ComponentType<any> | null = null;
  private activeIsClassComponent = false;
  private needsFreshRoot = false;
  private capturedRenderError: unknown = null;

  private currentScene: SerializableSceneNode | null = null;
  private lastGoodScene: SerializableSceneNode | null = null;
  private currentAccessibilityTree: unknown = null;
  private currentSceneHash = '';

  private version = 0;
  private buildCounter = 0;
  private lastBuildDir: string | null = null;
  private seq = 0;
  private frameNumber = 0;
  private startedAtMs = Date.now();
  private updateCount = 0;
  private errorCount = 0;
  private lastRebuildMs: number | null = null;
  private latenciesMs: number[] = [];
  private lastError: HmrErrorMessage | null = null;

  private rebuilding = false;
  private lifecycleGeneration = 0;
  private inFlightRebuild: Promise<void> | null = null;
  private pendingChange: { relPath: string; detectedAt: number } | null = null;
  private batchFirstDetectedAt: number | null = null;
  private batchChangedFile: string | null = null;

  private readonly HmrProxyRoot: React.FC<{ __hmrVersion: number }>;

  constructor(options: HmrWatcherOptions) {
    this.projectDir = path.resolve(options.projectDir);
    this.debounceMs = Math.max(1, options.debounceMs ?? 20);
    const device = resolveDevicePreset(options.device);
    this.width = options.width ?? device.width;
    this.height = options.height ?? device.height;
    this.safeArea = { ...device.safeArea };
    this.device = device;
    this.platform = options.platform ?? 'ios';
    this.watchEnabled = options.watch !== false;

    if (options.onMessage) {
      this.listeners.add(options.onMessage);
    }

    // Stable React component shell whose Fiber hosts functional App hooks so
    // `useState` / `useRef` / `useEffect` survive hot reloads when hook shape is compatible.
    const self = this;
    this.HmrProxyRoot = function HmrProxyRoot(_props: { __hmrVersion: number }) {
      const Comp = self.activeAppComponent;
      if (!Comp) return null;
      if (self.activeIsClassComponent) {
        return React.createElement(Comp);
      }
      return (Comp as (p: Record<string, unknown>) => React.ReactNode)({});
    };
  }

  onMessage(listener: (msg: HmrBroadcastMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  isRunning(): boolean {
    return this.running;
  }

  getProject(): ResolvedReactNativeProject | null {
    return this.project;
  }

  getCurrentScene(): SerializableSceneNode | null {
    return this.currentScene ? structuredClone(this.currentScene) : null;
  }

  getLastGoodScene(): SerializableSceneNode | null {
    return this.lastGoodScene ? structuredClone(this.lastGoodScene) : null;
  }

  getInitialKeyframePacket(): SceneDiffPacket {
    return encodeSceneDiff(null, this.currentScene, {
      seq: this.seq,
      frameNumber: this.frameNumber,
      displayTimestampMs: Math.max(0, Date.now() - this.startedAtMs),
      sceneHash: this.currentSceneHash,
      sentAtMs: Date.now(),
      forceKeyframe: true,
      accessibilityTree: this.currentAccessibilityTree,
      // The dashboard applier (packages/web/public/index.html) reads pathScheme and handles both
      // schemes; positional keeps this packet compatible with older dashboard builds.
      pathScheme: 'positional',
    });
  }

  getStats(): HmrWatcherStats {
    return {
      running: this.running,
      projectDir: this.projectDir,
      projectName: this.project?.name ?? null,
      entryPath: this.project?.entryPath ?? null,
      version: this.version,
      updateCount: this.updateCount,
      errorCount: this.errorCount,
      lastRebuildMs: this.lastRebuildMs,
      p50RebuildMs: Math.round(computePercentile(this.latenciesMs, 50) * 100) / 100,
      maxRebuildMs:
        this.latenciesMs.length > 0 ? Math.round(Math.max(...this.latenciesMs) * 100) / 100 : 0,
      latenciesMs: [...this.latenciesMs],
      lastError: this.lastError ? { ...this.lastError } : null,
    };
  }

  async start(): Promise<SceneDiffPacket> {
    if (this.running) {
      return this.getInitialKeyframePacket();
    }
    const generation = ++this.lifecycleGeneration;
    this.startedAtMs = Date.now();
    this.outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hmr-bundle-'));

    // 1. Initial project resolution & mount
    this.project = resolveReactNativeProject(this.projectDir, {
      includeDataUris: true,
      platform: this.platform,
    });

    // The app bundle shares the host bridge singletons: expo-device / expo-constants describe this device.
    applyDeviceToExpoBridges(this.device);
    const initial = await this.bundleAndEvaluate(true, generation);
    if (!initial) {
      throw new Error('HmrWatcher: stopped during initial mount');
    }
    this.currentScene = initial.scene;
    this.lastGoodScene = initial.scene;
    this.currentAccessibilityTree = initial.accessibilityTree;
    this.currentSceneHash = initial.sceneHash;
    this.frameNumber = 1;

    // 2. Start Bun-native recursive fs.watch when enabled.
    // On Linux, recursive `fs.watch` creates an inotify watch on every subdir (including
    // `node_modules` and `.git`), exhausting `max_user_watches`; walk non-ignored dirs instead.
    this.running = true;
    if (this.watchEnabled) {
      const handleWatcherError = (err: unknown) => {
        if (!this.running) return;
        const errMsg: HmrErrorMessage = {
          type: 'hmr_error',
          version: ++this.version,
          changedFile: '',
          phase: 'resolve',
          error: err instanceof Error ? err.message : String(err),
          rebuildMs: 0,
          timestampMs: Date.now(),
        };
        this.errorCount += 1;
        this.lastError = errMsg;
        this.emit(errMsg);
      };

      if (process.platform === 'linux') {
        const isIgnoredDir = (dirAbs: string): boolean => {
          const relDir = toPosixRelative(this.projectDir, dirAbs);
          return Boolean(relDir && relDir.split('/').some((seg) => IGNORED_SEGMENTS.has(seg)));
        };
        const evictDirAndDescendants = (dirAbs: string): void => {
          evictDirWatchersTree(this.dirWatchers, dirAbs);
        };
        const attachDir = (dirAbs: string): boolean => {
          if (!this.running || isIgnoredDir(dirAbs)) return false;
          let st: fs.Stats;
          try {
            st = fs.lstatSync(dirAbs);
          } catch {
            return false;
          }
          if (!st.isDirectory() || st.isSymbolicLink()) return false;
          const existing = this.dirWatchers.get(dirAbs);
          if (existing) {
            if (existing.ino === st.ino) return false;
            evictDirAndDescendants(dirAbs);
          }
          try {
            const w = fs.watch(dirAbs, { recursive: false }, (_eventType, rawFilename) => {
              if (!this.running || !rawFilename) return;
              const full = path.join(dirAbs, String(rawFilename));
              const relPosix = toPosixRelative(this.projectDir, full);
              if (relPosix && relPosix.split('/').some((seg) => IGNORED_SEGMENTS.has(seg))) return;
              try {
                const childStat = fs.lstatSync(full);
                if (childStat.isDirectory() && !childStat.isSymbolicLink()) {
                  attachTree(full, true);
                  return;
                }
              } catch {
                // File or dir was deleted; clean up any stale watcher under `full`
                evictDirAndDescendants(full);
              }
              if (!shouldWatchRelativePath(relPosix)) return;
              this.scheduleRebuild(relPosix);
            });
            w.on('error', (err) => {
              evictDirAndDescendants(dirAbs);
              const code = (err as NodeJS.ErrnoException)?.code;
              if (code === 'ENOENT' || code === 'ENOTDIR') return;
              handleWatcherError(err);
            });
            this.dirWatchers.set(dirAbs, { watcher: w, ino: st.ino });
            return true;
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') {
              handleWatcherError(err);
            }
            return false;
          }
        };
        const attachTree = (rootDir: string, emitExistingFiles: boolean): void => {
          if (!attachDir(rootDir)) return;
          try {
            for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
              if (IGNORED_SEGMENTS.has(entry.name)) continue;
              const child = path.join(rootDir, entry.name);
              if (entry.isDirectory() && !entry.isSymbolicLink()) {
                attachTree(child, emitExistingFiles);
              } else if (emitExistingFiles && entry.isFile()) {
                const relPosix = toPosixRelative(this.projectDir, child);
                if (shouldWatchRelativePath(relPosix)) {
                  this.scheduleRebuild(relPosix);
                }
              }
            }
          } catch {
            // ignore unreadable subdir
          }
        };
        attachTree(this.projectDir, false);
      } else {
        this.watcher = fs.watch(this.projectDir, { recursive: true }, (_eventType, rawFilename) => {
          if (!this.running || !rawFilename) return;
          const relPosix = toPosixRelative(this.projectDir, String(rawFilename));
          if (!shouldWatchRelativePath(relPosix)) return;
          this.scheduleRebuild(relPosix);
        });
        this.watcher.on('error', handleWatcherError);
      }
    }

    return this.getInitialKeyframePacket();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.lifecycleGeneration += 1;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingChange = null;
    this.batchFirstDetectedAt = null;
    this.batchChangedFile = null;

    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore close errors
      }
      this.watcher = null;
    }
    for (const { watcher } of this.dirWatchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore close errors
      }
    }
    this.dirWatchers.clear();

    if (this.inFlightRebuild) {
      try {
        await this.inFlightRebuild;
      } catch {
        // ignore errors from cancelled in-flight rebuild
      }
    }

    if (this.root && !this.root.isUnmounted()) {
      try {
        this.root.unmount();
      } catch {
        // ignore unmount errors
      }
    }
    this.root = null;
    this.activeAppComponent = null;

    if (this.outDir && fs.existsSync(this.outDir)) {
      try {
        fs.rmSync(this.outDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
    this.outDir = null;
  }

  private emit(msg: HmrBroadcastMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch {
        // Never allow a listener error to crash the dev watcher
      }
    }
  }

  private scheduleRebuild(relPosix: string): void {
    const now = performance.now();
    if (this.batchFirstDetectedAt === null) {
      this.batchFirstDetectedAt = now;
    }
    this.batchChangedFile = relPosix;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.running) return;
      const changedFile = this.batchChangedFile ?? relPosix;
      const detectedAt = this.batchFirstDetectedAt ?? performance.now();
      this.batchFirstDetectedAt = null;
      this.batchChangedFile = null;
      void this.handleChange(changedFile, detectedAt);
    }, this.debounceMs);
  }

  private async handleChange(changedFile: string, detectedAt: number): Promise<void> {
    if (!this.running) return;
    if (this.rebuilding) {
      this.pendingChange = { relPath: changedFile, detectedAt };
      return;
    }

    const generation = this.lifecycleGeneration;
    this.rebuilding = true;
    const rebuildPromise = this.executeRebuild(changedFile, detectedAt, generation);
    this.inFlightRebuild = rebuildPromise;
    try {
      await rebuildPromise;
    } finally {
      if (this.inFlightRebuild === rebuildPromise) {
        this.inFlightRebuild = null;
      }
      this.rebuilding = false;
      if (this.pendingChange && this.running && generation === this.lifecycleGeneration) {
        const next = this.pendingChange;
        this.pendingChange = null;
        void this.handleChange(next.relPath, next.detectedAt);
      }
    }
  }

  private createManagedRoot(): FabricRoot {
    return createFabricRoot({
      safeArea: this.safeArea,
      window: { width: this.width, height: this.height, scale: this.device.scale },
      onUncaughtError: (error) => {
        this.capturedRenderError = error;
      },
      onRecoverableError: () => {
        // Ignore recoverable diagnostics during HMR
      },
    });
  }

  private layoutSceneTree(rawScene: any): {
    laidOut: LayoutNode;
    serializable: SerializableSceneNode;
    accessibilityTree: unknown;
    sceneHash: string;
  } {
    const viewport: Rect = { x: 0, y: 0, width: this.width, height: this.height };
    const laidOut = applyReactNativeFlexLayout(
      computeLayout(rawScene as SceneNodeInput, viewport),
      viewport
    );
    const serializable = stripSceneCallbacks(laidOut);
    if (!serializable) {
      throw new Error('HmrWatcher: App component rendered an empty scene tree');
    }
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const sceneHash = computeSceneHash(serializable);
    return { laidOut, serializable, accessibilityTree, sceneHash };
  }

  private async bundleAndEvaluate(
    isInitial: boolean,
    generation: number
  ): Promise<{
    scene: SerializableSceneNode;
    accessibilityTree: unknown;
    sceneHash: string;
    bundleMs: number;
    statePreserved: boolean;
  } | null> {
    if (!this.project || !this.outDir) {
      throw Object.assign(new Error('HmrWatcher: project not initialized'), {
        hmrPhase: 'resolve' as HmrErrorPhase,
      });
    }

    // 1. Bundle via Bun.build + createProjectResolverPlugin into a unique versioned dir
    // so Bun's ESM module loader always evaluates fresh compiled output.
    const prevBuildDir = this.lastBuildDir;
    const versionOutDir = path.join(this.outDir, `v${++this.buildCounter}`);
    let bundled;
    try {
      const resolverPlugin = createProjectResolverPlugin(this.project, {
        assetMode: 'data-uri',
        platform: this.platform,
      });
      bundled = await bundleReactNativeApp({
        entryPath: this.project.entryPath,
        outDir: versionOutDir,
        plugins: [resolverPlugin],
      });
    } catch (err) {
      try {
        fs.rmSync(versionOutDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      if (generation !== this.lifecycleGeneration || (!isInitial && !this.running)) {
        return null;
      }
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
        hmrPhase: 'bundle' as HmrErrorPhase,
      });
    }
    if (generation !== this.lifecycleGeneration || (!isInitial && !this.running)) {
      try {
        fs.rmSync(versionOutDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      return null;
    }
    this.lastBuildDir = versionOutDir;
    if (prevBuildDir && prevBuildDir !== versionOutDir) {
      try {
        fs.rmSync(prevBuildDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }

    // 2. Evaluate the fresh bundle outside the module registry (see evaluateBundleIsolated)
    let mod: { default?: React.ComponentType<any> };
    try {
      mod = await evaluateBundleIsolated<{ default?: React.ComponentType<any> }>(
        bundled.bundlePath
      );
    } catch (err) {
      if (generation !== this.lifecycleGeneration || (!isInitial && !this.running)) {
        return null;
      }
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
        hmrPhase: 'evaluate' as HmrErrorPhase,
      });
    }

    if (generation !== this.lifecycleGeneration || (!isInitial && !this.running)) {
      return null;
    }

    if (typeof mod.default !== 'function') {
      throw Object.assign(
        new Error(
          `HmrWatcher: entry "${this.project.entryPath}" does not export a default React component`
        ),
        { hmrPhase: 'evaluate' as HmrErrorPhase }
      );
    }

    const NextApp = mod.default;
    const nextIsClass = Boolean(NextApp.prototype && NextApp.prototype.isReactComponent);
    const prevComponent = this.activeAppComponent;
    const prevIsClass = this.activeIsClassComponent;

    let statePreserved = !isInitial && !this.needsFreshRoot && !nextIsClass && !prevIsClass;

    if (!this.root || this.root.isUnmounted() || this.needsFreshRoot) {
      if (this.root && !this.root.isUnmounted()) {
        try {
          this.root.unmount();
        } catch {
          // ignore
        }
      }
      this.root = this.createManagedRoot();
      this.needsFreshRoot = false;
      statePreserved = false;
    }

    // 3. Re-evaluate component tree on the persistent Fiber root
    this.activeAppComponent = NextApp;
    this.activeIsClassComponent = nextIsClass;
    this.capturedRenderError = null;

    const tryRender = (): any => {
      this.capturedRenderError = null;
      const tree = this.root!.render(
        React.createElement(this.HmrProxyRoot, { __hmrVersion: this.version + 1 })
      );
      if (this.capturedRenderError) {
        const err = this.capturedRenderError;
        this.capturedRenderError = null;
        throw err;
      }
      return tree;
    };

    let rawScene: any;
    try {
      rawScene = tryRender();
    } catch (err) {
      if (!isInitial && isHookMismatchError(err)) {
        // Hook shape changed: fall back cleanly to a fresh React root without crashing
        try {
          this.root.unmount();
        } catch {
          // ignore
        }
        this.root = this.createManagedRoot();
        statePreserved = false;
        try {
          rawScene = tryRender();
        } catch (retryErr) {
          this.activeAppComponent = prevComponent;
          this.activeIsClassComponent = prevIsClass;
          this.needsFreshRoot = true;
          throw Object.assign(
            retryErr instanceof Error ? retryErr : new Error(String(retryErr)),
            { hmrPhase: 'render' as HmrErrorPhase }
          );
        }
      } else {
        this.activeAppComponent = prevComponent;
        this.activeIsClassComponent = prevIsClass;
        this.needsFreshRoot = true;
        throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
          hmrPhase: 'render' as HmrErrorPhase,
        });
      }
    }

    if (!rawScene || typeof rawScene !== 'object' || typeof rawScene.type !== 'string') {
      this.activeAppComponent = prevComponent;
      this.activeIsClassComponent = prevIsClass;
      this.needsFreshRoot = true;
      throw Object.assign(
        new Error('HmrWatcher: App component did not return a valid SceneNode tree'),
        { hmrPhase: 'render' as HmrErrorPhase }
      );
    }

    const { serializable, accessibilityTree, sceneHash } = this.layoutSceneTree(rawScene);
    return {
      scene: serializable,
      accessibilityTree,
      sceneHash,
      bundleMs: bundled.durationMs,
      statePreserved,
    };
  }

  private async executeRebuild(
    changedFile: string,
    detectedAt: number,
    generation: number
  ): Promise<void> {
    if (!this.running || generation !== this.lifecycleGeneration) return;
    const nextVersion = ++this.version;

    try {
      // Re-resolve project metadata when config files change
      if (
        changedFile === 'package.json' ||
        changedFile === 'tsconfig.json' ||
        !this.project
      ) {
        try {
          this.project = resolveReactNativeProject(this.projectDir, {
            includeDataUris: true,
            platform: this.platform,
          });
        } catch (err) {
          throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
            hmrPhase: 'resolve' as HmrErrorPhase,
          });
        }
      }

      const prevScene = this.lastGoodScene;
      const result = await this.bundleAndEvaluate(false, generation);
      if (!result || !this.running || generation !== this.lifecycleGeneration) {
        return;
      }

      this.frameNumber += 1;
      const diff = encodeSceneDiff(prevScene, result.scene, {
        seq: ++this.seq,
        frameNumber: this.frameNumber,
        displayTimestampMs: Math.max(0, Date.now() - this.startedAtMs),
        sceneHash: result.sceneHash,
        sentAtMs: Date.now(),
        forceKeyframe: !prevScene,
        accessibilityTree: result.accessibilityTree,
        // hmr_update diffs reach the dashboard, whose inline applier is positional-only.
        pathScheme: 'positional',
      });

      this.currentScene = result.scene;
      this.lastGoodScene = result.scene;
      this.currentAccessibilityTree = result.accessibilityTree;
      this.currentSceneHash = result.sceneHash;
      this.lastError = null;

      const rebuildMs = Math.round((performance.now() - detectedAt) * 100) / 100;
      this.lastRebuildMs = rebuildMs;
      this.latenciesMs.push(rebuildMs);
      this.updateCount += 1;

      const updateMsg: HmrUpdateMessage = {
        type: 'hmr_update',
        version: nextVersion,
        changedFile,
        rebuildMs,
        bundleMs: result.bundleMs,
        timestampMs: Date.now(),
        statePreserved: result.statePreserved,
        diff,
      };
      this.emit(updateMsg);
    } catch (err) {
      if (!this.running || generation !== this.lifecycleGeneration) {
        return;
      }
      const rebuildMs = Math.round((performance.now() - detectedAt) * 100) / 100;
      const phase: HmrErrorPhase =
        (err as { hmrPhase?: HmrErrorPhase })?.hmrPhase ?? 'bundle';
      const errorText = err instanceof Error ? err.message : String(err);

      const errMsg: HmrErrorMessage = {
        type: 'hmr_error',
        version: nextVersion,
        changedFile,
        phase,
        error: errorText,
        rebuildMs,
        timestampMs: Date.now(),
      };
      this.errorCount += 1;
      this.lastError = errMsg;
      this.emit(errMsg);
    }
  }
}

/**
 * Starts a self-contained Bun HTTP + WebSocket HMR dev server for an arbitrary
 * RN/Expo project directory. Sends an initial keyframe on `/ws` connect and
 * broadcasts live `hmr_update` / `hmr_error` frames on file edits.
 */
export async function startHmrServer(options: HmrServerOptions): Promise<HmrServerHandle> {
  const HMR_TOPIC = 'openpeach-hmr';
  const hostname = options.hostname ?? '127.0.0.1';
  const port = options.port ?? 0;

  const watcher = new HmrWatcher(options);
  await watcher.start();

  let nextClientId = 1;
  const sockets = new Set<ServerWebSocket<{ clientId: string; encoding: 'json' | 'binary' }>>();

  const server = Bun.serve<{ clientId: string; encoding: 'json' | 'binary' }>({
    hostname,
    port,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/ws') {
        const clientId = `hmr-client-${nextClientId++}`;
        const enc = url.searchParams.get('encoding')?.toLowerCase();
        const encoding: 'json' | 'binary' =
          enc === 'binary' || enc === 'opsd' || url.searchParams.get('binary') === '1'
            ? 'binary'
            : 'json';
        if (srv.upgrade(req, { data: { clientId, encoding } })) {
          return undefined;
        }
        return new Response('WebSocket upgrade failed', { status: 400 });
      }
      if (url.pathname === '/api/hmr/stats') {
        return Response.json(watcher.getStats());
      }
      return new Response('OpenPeach HMR Server', { status: 200 });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.subscribe(HMR_TOPIC);
        const keyframe = watcher.getInitialKeyframePacket();
        if (ws.data.encoding === 'binary') {
          ws.sendBinary(encodeSceneDiffBinary(keyframe));
        } else {
          ws.send(JSON.stringify(keyframe));
        }
        const lastError = watcher.getStats().lastError;
        if (lastError) {
          ws.send(JSON.stringify(lastError));
        }
      },
      message() {
        // Read-only HMR stream clients do not need to send messages
      },
      close(ws) {
        sockets.delete(ws);
        ws.unsubscribe(HMR_TOPIC);
      },
    },
  });

  const unsubscribe = watcher.onMessage((msg) => {
    const payload = JSON.stringify(msg);
    server.publish(HMR_TOPIC, payload);
  });

  const actualPort = server.port ?? port;
  return {
    server,
    watcher,
    port: actualPort,
    httpUrl: `http://${hostname}:${actualPort}`,
    wsUrl: `ws://${hostname}:${actualPort}/ws`,
    async stop() {
      unsubscribe();
      await watcher.stop();
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      sockets.clear();
      server.stop(true);
    },
  };
}
