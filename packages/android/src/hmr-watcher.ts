import fs from 'node:fs';
import path from 'node:path';
import { normalizeBridgeRootScene } from '../../cli/src/bridge-scene.ts';
import { createRebuildScheduler, type RebuildScheduler } from '../../cli/src/rebuild-scheduler.ts';
import {
  resolveDevicePreset,
  type DevicePreset,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import {
  buildAccessibilityTree,
  computeLayout,
  mapPointIntoChildren,
  type LayoutNode,
  type Rect,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import {
  encodeSceneDiff,
  stripSceneCallbacks,
  type HmrErrorMessage,
  type HmrErrorPhase,
  type HmrUpdateMessage,
  type InputEvent,
  type SceneDiffPacket,
  type SerializableSceneNode,
  type ServerStreamMessage,
} from '../../streaming/src/protocol.ts';
import {
  AndroidJvmWorker,
  type AndroidCompileAndReloadSuccess,
  type AndroidInputPayload,
  type AndroidWorkerError,
} from './jvm-worker.ts';
import type { AndroidProjectScan } from './project-scanner.ts';

export interface AndroidHmrWatcherOptions {
  projectDir: string;
  device?: DevicePreset | DevicePresetId;
  /** Debounce window in ms before scheduling a rebuild (default: 150). */
  debounceMs?: number;
  /** Whether to attach `fs.watch` on `projectDir` (default: true). */
  watch?: boolean;
  /** Optional custom build cache root (must be outside `projectDir`). */
  cacheRoot?: string;
  compileTimeoutMs?: number;
  rpcTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  kotlincBin?: string;
  javaBin?: string;
  onMessage?: (msg: ServerStreamMessage) => void;
}

export interface AndroidHitTestMatch {
  node: LayoutNode;
  nodePath: string;
  testID?: string;
}

export interface AndroidSceneSnapshot {
  scene: SerializableSceneNode | null;
  accessibilityTree: unknown;
  sceneHash: string;
  frameNumber: number;
  version: number;
  device: DevicePreset;
  stateSnapshot: Record<string, unknown> | null;
  scan: AndroidProjectScan | null;
  lastError: HmrErrorMessage | null;
}

export interface AndroidHmrWatcherStats {
  running: boolean;
  projectDir: string;
  version: number;
  updateCount: number;
  errorCount: number;
  lastRebuildMs: number | null;
  lastError: HmrErrorMessage | null;
}

export const IGNORED_WATCH_DIRS = new Set([
  '.git',
  'build',
  '.gradle',
  '.idea',
  '.omo',
  'node_modules',
  'target',
  'dist',
]);

const GRADLE_WATCH_FILES = new Set([
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
]);

function toPosixRelative(rootDir: string, filename: string): string {
  const rel = path.isAbsolute(filename) ? path.relative(rootDir, filename) : filename;
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Determines whether a project-relative POSIX path should trigger an Android HMR rebuild.
 * Watches `.kt`, `strings.xml` (and `res/values*.xml`), `res/drawable*`, and `build.gradle(.kts)` / `settings.gradle(.kts)`,
 * while strictly ignoring `build/`, `.gradle/`, `.git/`, `.idea/`, `.omo/`, `node_modules/`.
 */
export function shouldWatchAndroidPath(relPosix: string): boolean {
  if (!relPosix) return false;
  const normalized = relPosix.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.startsWith('..')) return false;

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (IGNORED_WATCH_DIRS.has(seg)) {
      return false;
    }
  }

  const base = segments[segments.length - 1] ?? '';
  if (!base || base.startsWith('.') || base.endsWith('~') || base.endsWith('.tmp') || base.endsWith('.swp')) {
    return false;
  }

  if (GRADLE_WATCH_FILES.has(base)) {
    return true;
  }
  if (base.endsWith('.kt')) {
    return true;
  }
  if (base === 'strings.xml' || /(^|\/)res\/values(-[^/]+)?\/[^/]+\.xml$/.test(normalized)) {
    return true;
  }
  if (/(^|\/)res\/drawable(-[^/]+)?\/[^/]+$/.test(normalized)) {
    return true;
  }
  return false;
}

export function computeSceneHash(scene: SerializableSceneNode | null): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(JSON.stringify(scene));
  return hasher.digest('hex').slice(0, 12);
}

function pointInsideNode(node: LayoutNode, x: number, y: number): boolean {
  const rect = node.presentationRect ?? node.modelRect;
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

function isPrimaryTapInteractive(node: LayoutNode): boolean {
  return (
    node.type === 'Button' ||
    node.type === 'Switch' ||
    node.type === 'TextInput' ||
    node.accessibilityRole === 'button' ||
    node.accessibilityRole === 'switch' ||
    node.accessibilityRole === 'textbox'
  );
}

function isScrollableNode(node: LayoutNode): boolean {
  return node.type === 'ScrollView' || node.accessibilityRole === 'list';
}

function isTextInputNode(node: LayoutNode): boolean {
  return node.type === 'TextInput' || node.accessibilityRole === 'textbox';
}

/**
 * Traverses a laid-out Scene IR tree at `(x, y)` in reverse paint order, returning
 * the chain of matching nodes from deepest hit up to the root, each paired with its
 * deterministic Kotlin handler path (`root`, `root/0`, `root/0/1`, ...).
 */
function collectHitChain(
  node: LayoutNode | null,
  nodePath: string,
  x: number,
  y: number
): AndroidHitTestMatch[] {
  if (!node || (node.presentationTransform?.opacity ?? 1) <= 0.01) {
    return [];
  }

  const inside = pointInsideNode(node, x, y);
  if (!inside && node.style?.overflow === 'hidden') {
    return [];
  }

  const local = mapPointIntoChildren(node, x, y);
  const children = node.children ?? [];

  if (local && children.length > 0) {
    const indexed = children.map((child, idx) => ({
      child,
      idx,
      z: child.style?.zIndex ?? 0,
    }));
    if (indexed.length > 1 && indexed.some((e) => e.z !== 0)) {
      indexed.sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx));
    }

    for (let i = indexed.length - 1; i >= 0; i--) {
      const entry = indexed[i]!;
      const childPath = `${nodePath}/${entry.idx}`;
      const childChain = collectHitChain(entry.child, childPath, local.x, local.y);
      if (childChain.length > 0) {
        if (inside) {
          childChain.push({ node, nodePath, testID: node.testID });
        }
        return childChain;
      }
    }
  }

  if (inside) {
    return [{ node, nodePath, testID: node.testID }];
  }
  return [];
}

function findFirstMatchingNode(
  node: LayoutNode | null,
  nodePath: string,
  predicate: (n: LayoutNode) => boolean
): AndroidHitTestMatch | null {
  if (!node) return null;
  if (predicate(node)) {
    return { node, nodePath, testID: node.testID };
  }
  const children = node.children ?? [];
  for (let i = 0; i < children.length; i++) {
    const found = findFirstMatchingNode(children[i]!, `${nodePath}/${i}`, predicate);
    if (found) return found;
  }
  return null;
}

/**
 * Performs Bun-side hit-testing against a laid-out Android Scene IR tree to resolve
 * the target `testID` and deterministic `nodePath` (`root/0/1`) before dispatching
 * RPC inputs to `AndroidJvmWorker`.
 */
export function hitTestAndroidScene(
  root: LayoutNode | null,
  x: number,
  y: number,
  kind: 'tap' | 'scroll' | 'text' = 'tap'
): AndroidHitTestMatch | null {
  if (!root) return null;
  const chain = collectHitChain(root, 'root', x, y);
  if (chain.length === 0) return null;

  if (kind === 'scroll') {
    const scrollable = chain.find((m) => isScrollableNode(m.node));
    if (scrollable) return scrollable;
    return findFirstMatchingNode(root, 'root', isScrollableNode);
  }

  if (kind === 'text') {
    const input = chain.find((m) => isTextInputNode(m.node));
    if (input) return input;
    return findFirstMatchingNode(root, 'root', isTextInputNode);
  }

  // For tap/press: prefer deepest Button/Switch/TextInput in the hit chain so tapping
  // a Button's inner Text label resolves to the enclosing Button handler.
  const primary = chain.find((m) => isPrimaryTapInteractive(m.node));
  if (primary) return primary;

  // Next, prefer deepest hit node with an explicit testID (e.g. Modifier.clickable Box/Card).
  const tagged = chain.find((m) => Boolean(m.testID));
  if (tagged) return tagged;

  // Otherwise return the deepest hit node itself so positional nodePath handlers still match.
  return chain[0] ?? null;
}

function normalizeErrorPhase(phase: unknown): HmrErrorPhase {
  if (phase === 'resolve' || phase === 'compile' || phase === 'evaluate' || phase === 'render') {
    return phase;
  }
  return 'compile';
}

export class AndroidHmrWatcher {
  readonly projectDir: string;
  readonly debounceMs: number;
  readonly watchEnabled: boolean;

  private activeDevice: DevicePreset;
  private readonly worker: AndroidJvmWorker;
  private readonly scheduler: RebuildScheduler;
  private readonly listeners = new Set<(msg: ServerStreamMessage) => void>();

  private watcher: fs.FSWatcher | null = null;
  private dirWatchers = new Map<string, { watcher: fs.FSWatcher; ino: number }>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingChangedFile: string | null = null;
  private batchFirstDetectedAt: number | null = null;
  private running = false;

  private rawScene: Record<string, unknown> | null = null;
  private currentLayoutNode: LayoutNode | null = null;
  private currentScene: SerializableSceneNode | null = null;
  private lastGoodScene: SerializableSceneNode | null = null;
  private currentAccessibilityTree: unknown = null;
  private currentSceneHash = '';
  private lastScan: AndroidProjectScan | null = null;
  private lastStateSnapshot: Record<string, unknown> | null = null;
  private focusedTextInput: { testID?: string; nodePath: string } | null = null;

  private version = 0;
  private seq = 0;
  private frameNumber = 0;
  private lifecycleGeneration = 0;
  private startedAtMs = Date.now();
  private updateCount = 0;
  private errorCount = 0;
  private lastRebuildMs: number | null = null;
  private lastError: HmrErrorMessage | null = null;

  constructor(options: AndroidHmrWatcherOptions) {
    this.projectDir = path.resolve(options.projectDir);
    this.debounceMs = Math.max(10, options.debounceMs ?? 150);
    this.watchEnabled = options.watch !== false;
    this.activeDevice = resolveDevicePreset(options.device ?? 'pixel-9');

    if (options.onMessage) {
      this.listeners.add(options.onMessage);
    }

    this.worker = new AndroidJvmWorker({
      projectDir: this.projectDir,
      cacheRoot: options.cacheRoot,
      compileTimeoutMs: options.compileTimeoutMs,
      rpcTimeoutMs: options.rpcTimeoutMs,
      shutdownTimeoutMs: options.shutdownTimeoutMs,
      kotlincBin: options.kotlincBin,
      javaBin: options.javaBin,
    });

    this.scheduler = createRebuildScheduler<{
      result: AndroidCompileAndReloadSuccess | AndroidWorkerError;
      startedAt: number;
    }>({
      build: async () => {
        const startedAt = this.batchFirstDetectedAt ?? performance.now();
        this.batchFirstDetectedAt = null;
        const changedFile = this.pendingChangedFile ?? '';
        const result = await this.worker.compileAndReload(changedFile || undefined);
        return { result, startedAt };
      },
      onBuilt: ({ result, startedAt }, changedFile) => {
        if (!this.running) return;
        const rebuildMs = Math.round((performance.now() - startedAt) * 100) / 100;
        this.applyReloadResult(result, changedFile, rebuildMs);
      },
      onError: (err, changedFile) => {
        if (!this.running) return;
        const errMsg: HmrErrorMessage = {
          type: 'hmr_error',
          version: ++this.version,
          changedFile,
          phase: 'compile',
          error: err instanceof Error ? err.message : String(err),
          rebuildMs: 0,
          timestampMs: Date.now(),
        };
        this.errorCount += 1;
        this.lastError = errMsg;
        this.emit(errMsg);
      },
    });
  }

  onMessage(listener: (msg: ServerStreamMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  isRunning(): boolean {
    return this.running;
  }

  getDevice(): DevicePreset {
    return this.activeDevice;
  }

  getWorker(): AndroidJvmWorker {
    return this.worker;
  }

  getWorkerPid(): number | null {
    return this.worker.getWorkerPid();
  }

  getLastScan(): AndroidProjectScan | null {
    return this.lastScan ?? this.worker.getLastScan();
  }

  getLastHmrError(): HmrErrorMessage | null {
    return this.lastError ? { ...this.lastError } : null;
  }

  getCurrentLayoutNode(): LayoutNode | null {
    return this.currentLayoutNode;
  }

  getCurrentScene(): SerializableSceneNode | null {
    return this.currentScene ? structuredClone(this.currentScene) : null;
  }

  getLastGoodScene(): SerializableSceneNode | null {
    return this.lastGoodScene ? structuredClone(this.lastGoodScene) : null;
  }

  getSceneSnapshot(): AndroidSceneSnapshot {
    return {
      scene: this.getCurrentScene(),
      accessibilityTree: this.currentAccessibilityTree
        ? structuredClone(this.currentAccessibilityTree)
        : null,
      sceneHash: this.currentSceneHash,
      frameNumber: this.frameNumber,
      version: this.version,
      device: this.activeDevice,
      stateSnapshot: this.lastStateSnapshot ? structuredClone(this.lastStateSnapshot) : null,
      scan: this.getLastScan(),
      lastError: this.getLastHmrError(),
    };
  }

  getStats(): AndroidHmrWatcherStats {
    return {
      running: this.running,
      projectDir: this.projectDir,
      version: this.version,
      updateCount: this.updateCount,
      errorCount: this.errorCount,
      lastRebuildMs: this.lastRebuildMs,
      lastError: this.getLastHmrError(),
    };
  }

  getInitialKeyframePacket(): SceneDiffPacket | null {
    if (!this.currentScene) return null;
    return encodeSceneDiff(null, this.currentScene, {
      seq: this.seq,
      frameNumber: this.frameNumber,
      displayTimestampMs: Math.max(0, Date.now() - this.startedAtMs),
      sceneHash: this.currentSceneHash,
      sentAtMs: Date.now(),
      forceKeyframe: true,
      accessibilityTree: this.currentAccessibilityTree,
      pathScheme: 'positional',
    });
  }

  async start(): Promise<SceneDiffPacket | null> {
    if (this.running) {
      return this.getInitialKeyframePacket();
    }

    const generation = ++this.lifecycleGeneration;
    this.startedAtMs = Date.now();
    this.running = true;

    const startedAt = performance.now();
    const initial = await this.worker.compileAndReload();
    const rebuildMs = Math.round((performance.now() - startedAt) * 100) / 100;

    if (!this.running || generation !== this.lifecycleGeneration) {
      return null;
    }

    if (initial.ok) {
      try {
        const processed = this.layoutRawScene(initial.scene, this.activeDevice);
        this.rawScene = initial.scene;
        this.currentLayoutNode = processed.laidOut;
        this.currentScene = processed.serializable;
        this.lastGoodScene = processed.serializable;
        this.currentAccessibilityTree = processed.accessibilityTree;
        this.currentSceneHash = processed.sceneHash;
        this.lastScan = initial.scan;
        this.lastStateSnapshot = initial.stateSnapshot;
        this.lastError = null;
        this.version = 1;
        this.frameNumber = 1;
        this.seq = 1;
        this.lastRebuildMs = rebuildMs;
      } catch (err) {
        this.recordRenderError(err, '', rebuildMs);
      }
    } else {
      this.recordWorkerError(initial, initial.changedFile ?? '', rebuildMs);
    }

    if (this.watchEnabled && this.running && generation === this.lifecycleGeneration) {
      this.startFileWatcher();
    }

    return this.getInitialKeyframePacket();
  }

  /**
   * Manually triggers a debounced-free rebuild through the non-overlapping scheduler
   * (useful for deterministic testing or programmatic reloads).
   */
  async triggerRebuild(changedFile = ''): Promise<void> {
    if (!this.running) return;
    this.pendingChangedFile = changedFile;
    this.batchFirstDetectedAt = performance.now();
    await this.scheduler.request(changedFile);
  }

  /**
   * Hit-tests an incoming simulator `InputEvent` against the laid-out Scene IR in Bun,
   * forwards the resolved `testID` / `nodePath` to `AndroidJvmWorker.dispatchInput()`,
   * re-normalizes + re-layouts + diffs the updated Scene IR, and broadcasts `scene_diff`.
   */
  async handleInput(event: InputEvent): Promise<SceneDiffPacket | null> {
    if (!this.running || !this.currentLayoutNode) {
      return null;
    }

    const payload = this.resolveInputPayload(event);
    if (!payload) {
      return null;
    }

    const generation = this.lifecycleGeneration;
    const startedAt = performance.now();
    const res = await this.worker.dispatchInput(payload);
    const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;

    if (!this.running || generation !== this.lifecycleGeneration) {
      return null;
    }

    if (!res.ok) {
      this.recordWorkerError(res, '', elapsedMs);
      return null;
    }

    try {
      const prevScene = this.lastGoodScene;
      const processed = this.layoutRawScene(res.scene, this.activeDevice);
      this.rawScene = res.scene;
      this.currentLayoutNode = processed.laidOut;
      this.currentScene = processed.serializable;
      this.lastGoodScene = processed.serializable;
      this.currentAccessibilityTree = processed.accessibilityTree;
      this.currentSceneHash = processed.sceneHash;
      this.lastStateSnapshot = res.stateSnapshot;
      this.lastError = null;

      this.frameNumber += 1;
      const packet = encodeSceneDiff(prevScene, processed.serializable, {
        seq: ++this.seq,
        frameNumber: this.frameNumber,
        displayTimestampMs: Math.max(0, Date.now() - this.startedAtMs),
        sceneHash: processed.sceneHash,
        sentAtMs: Date.now(),
        forceKeyframe: !prevScene,
        accessibilityTree: processed.accessibilityTree,
        pathScheme: 'positional',
      });

      this.emit(packet);
      return packet;
    } catch (err) {
      this.recordRenderError(err, '', elapsedMs);
      return null;
    }
  }

  /**
   * Updates the active device preset, re-renders/re-layouts at the new viewport
   * dimensions, emits a fresh keyframe `SceneDiffPacket`, and returns it.
   */
  async switchDevice(preset: DevicePreset | DevicePresetId): Promise<SceneDiffPacket | null> {
    this.activeDevice = resolveDevicePreset(preset);
    const generation = this.lifecycleGeneration;

    let nextRaw = this.rawScene;
    if (this.running && this.worker.isRunning()) {
      const rendered = await this.worker.render();
      if (!this.running || generation !== this.lifecycleGeneration) {
        return null;
      }
      if (rendered.ok) {
        nextRaw = rendered.scene;
        this.lastStateSnapshot = rendered.stateSnapshot;
      }
    }

    if (!nextRaw) {
      return null;
    }

    try {
      const processed = this.layoutRawScene(nextRaw, this.activeDevice);
      this.rawScene = nextRaw;
      this.currentLayoutNode = processed.laidOut;
      this.currentScene = processed.serializable;
      this.lastGoodScene = processed.serializable;
      this.currentAccessibilityTree = processed.accessibilityTree;
      this.currentSceneHash = processed.sceneHash;

      this.frameNumber += 1;
      const keyframe = encodeSceneDiff(null, processed.serializable, {
        seq: ++this.seq,
        frameNumber: this.frameNumber,
        displayTimestampMs: Math.max(0, Date.now() - this.startedAtMs),
        sceneHash: processed.sceneHash,
        sentAtMs: Date.now(),
        forceKeyframe: true,
        accessibilityTree: processed.accessibilityTree,
        pathScheme: 'positional',
      });

      this.emit(keyframe);
      return keyframe;
    } catch (err) {
      this.recordRenderError(err, '', 0);
      return null;
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    this.lifecycleGeneration += 1;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingChangedFile = null;
    this.batchFirstDetectedAt = null;

    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore watcher close errors
      }
      this.watcher = null;
    }
    for (const { watcher } of this.dirWatchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore watcher close errors
      }
    }
    this.dirWatchers.clear();

    await this.worker.stop();
    this.listeners.clear();
  }

  private emit(msg: ServerStreamMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private startFileWatcher(): void {
    if (this.watcher || this.dirWatchers.size > 0) return;
    const emitWatchError = (err: unknown) => {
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
    try {
      if (process.platform === 'linux') {
        const isIgnoredDir = (dirAbs: string): boolean => {
          const relDir = toPosixRelative(this.projectDir, dirAbs);
          return Boolean(relDir && relDir.split('/').some((seg) => IGNORED_WATCH_DIRS.has(seg)));
        };
        const evictDirAndDescendants = (dirAbs: string): void => {
          if (!this.dirWatchers.has(dirAbs)) return;
          const prefix = dirAbs.endsWith(path.sep) ? dirAbs : dirAbs + path.sep;
          for (const [k, entry] of this.dirWatchers) {
            if (k === dirAbs || k.startsWith(prefix)) {
              this.dirWatchers.delete(k);
              try {
                entry.watcher.close();
              } catch {
                // ignore
              }
            }
          }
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
              if (relPosix && relPosix.split('/').some((seg) => IGNORED_WATCH_DIRS.has(seg))) return;
              try {
                const childStat = fs.lstatSync(full);
                if (childStat.isDirectory() && !childStat.isSymbolicLink()) {
                  attachTree(full, true);
                  return;
                }
              } catch {
                evictDirAndDescendants(full);
              }
              if (!shouldWatchAndroidPath(relPosix)) return;
              this.scheduleDebouncedRebuild(relPosix);
            });
            w.on('error', (err) => {
              evictDirAndDescendants(dirAbs);
              const code = (err as NodeJS.ErrnoException)?.code;
              if (code === 'ENOENT' || code === 'ENOTDIR') return;
              emitWatchError(err);
            });
            this.dirWatchers.set(dirAbs, { watcher: w, ino: st.ino });
            return true;
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') {
              emitWatchError(err);
            }
            return false;
          }
        };
        const attachTree = (rootDir: string, emitExistingFiles: boolean): void => {
          if (!attachDir(rootDir)) return;
          try {
            for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
              if (IGNORED_WATCH_DIRS.has(entry.name)) continue;
              const child = path.join(rootDir, entry.name);
              if (entry.isDirectory() && !entry.isSymbolicLink()) {
                attachTree(child, emitExistingFiles);
              } else if (emitExistingFiles && entry.isFile()) {
                const relPosix = toPosixRelative(this.projectDir, child);
                if (shouldWatchAndroidPath(relPosix)) {
                  this.scheduleDebouncedRebuild(relPosix);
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
          if (!shouldWatchAndroidPath(relPosix)) return;
          this.scheduleDebouncedRebuild(relPosix);
        });

        this.watcher.on('error', emitWatchError);
      }
    } catch (err) {
      emitWatchError(err);
    }
  }

  private scheduleDebouncedRebuild(relPath: string): void {
    if (!this.running) return;
    if (this.batchFirstDetectedAt === null) {
      this.batchFirstDetectedAt = performance.now();
    }
    this.pendingChangedFile = relPath;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.running) return;
      const changedFile = this.pendingChangedFile ?? relPath;
      void this.scheduler.request(changedFile);
    }, this.debounceMs);
  }

  private layoutRawScene(
    rawScene: Record<string, unknown>,
    device: DevicePreset
  ): {
    laidOut: LayoutNode;
    serializable: SerializableSceneNode;
    accessibilityTree: unknown;
    sceneHash: string;
  } {
    const normalized = normalizeBridgeRootScene(rawScene, '#FFFFFF', device);
    const viewport: Rect = { x: 0, y: 0, width: device.width, height: device.height };
    const laidOut = computeLayout(normalized as SceneNodeInput, viewport);
    const accessibilityTree = buildAccessibilityTree(laidOut);
    const serializable = stripSceneCallbacks(laidOut);
    if (!serializable) {
      throw new Error('AndroidHmrWatcher: Compose entry rendered an empty scene tree');
    }
    const sceneHash = computeSceneHash(serializable);
    return { laidOut, serializable, accessibilityTree, sceneHash };
  }

  private applyReloadResult(
    result: AndroidCompileAndReloadSuccess | AndroidWorkerError,
    changedFile: string,
    rebuildMs: number
  ): void {
    if (!result.ok) {
      this.recordWorkerError(result, changedFile, rebuildMs);
      return;
    }

    try {
      const prevScene = this.lastGoodScene;
      const processed = this.layoutRawScene(result.scene, this.activeDevice);
      this.rawScene = result.scene;
      this.currentLayoutNode = processed.laidOut;
      this.currentScene = processed.serializable;
      this.lastGoodScene = processed.serializable;
      this.currentAccessibilityTree = processed.accessibilityTree;
      this.currentSceneHash = processed.sceneHash;
      this.lastScan = result.scan;
      this.lastStateSnapshot = result.stateSnapshot;
      this.lastError = null;

      this.frameNumber += 1;
      const diff = encodeSceneDiff(prevScene, processed.serializable, {
        seq: ++this.seq,
        frameNumber: this.frameNumber,
        displayTimestampMs: Math.max(0, Date.now() - this.startedAtMs),
        sceneHash: processed.sceneHash,
        sentAtMs: Date.now(),
        forceKeyframe: !prevScene,
        accessibilityTree: processed.accessibilityTree,
        pathScheme: 'positional',
      });

      this.lastRebuildMs = rebuildMs;
      this.updateCount += 1;

      const updateMsg: HmrUpdateMessage = {
        type: 'hmr_update',
        version: ++this.version,
        changedFile,
        rebuildMs,
        bundleMs: result.compileMs,
        timestampMs: Date.now(),
        statePreserved: result.statePreserved,
        diff,
      };
      this.emit(updateMsg);
    } catch (err) {
      this.recordRenderError(err, changedFile, rebuildMs);
    }
  }

  private recordWorkerError(
    result: AndroidWorkerError,
    changedFile: string,
    rebuildMs: number
  ): void {
    const errMsg: HmrErrorMessage = {
      type: 'hmr_error',
      version: ++this.version,
      changedFile: changedFile || result.changedFile || '',
      phase: normalizeErrorPhase(result.phase),
      error: result.error,
      rebuildMs,
      timestampMs: Date.now(),
    };
    this.errorCount += 1;
    this.lastError = errMsg;
    this.emit(errMsg);
  }

  private recordRenderError(err: unknown, changedFile: string, rebuildMs: number): void {
    const errMsg: HmrErrorMessage = {
      type: 'hmr_error',
      version: ++this.version,
      changedFile,
      phase: 'render',
      error: err instanceof Error ? err.message : String(err),
      rebuildMs,
      timestampMs: Date.now(),
    };
    this.errorCount += 1;
    this.lastError = errMsg;
    this.emit(errMsg);
  }

  private resolveInputPayload(event: InputEvent): AndroidInputPayload | null {
    const root = this.currentLayoutNode;
    if (!root) return null;

    if (event.type === 'tap') {
      const hit = hitTestAndroidScene(root, event.x, event.y, 'tap');
      if (!hit) return null;
      if (isTextInputNode(hit.node)) {
        this.focusedTextInput = { testID: hit.testID, nodePath: hit.nodePath };
      }
      return {
        type: 'tap',
        targetId: hit.testID,
        nodePath: hit.nodePath,
      };
    }

    if (event.type === 'text') {
      if (event.testID) {
        const match = findFirstMatchingNode(root, 'root', (n) => n.testID === event.testID);
        return {
          type: 'text',
          targetId: event.testID,
          nodePath: match?.nodePath,
          text: event.value,
        };
      }
      if (this.focusedTextInput) {
        return {
          type: 'text',
          targetId: this.focusedTextInput.testID,
          nodePath: this.focusedTextInput.nodePath,
          text: event.value,
        };
      }
      const firstInput = findFirstMatchingNode(root, 'root', isTextInputNode);
      if (!firstInput) return null;
      return {
        type: 'text',
        targetId: firstInput.testID,
        nodePath: firstInput.nodePath,
        text: event.value,
      };
    }

    if (event.type === 'scroll') {
      if (event.testID) {
        const match = findFirstMatchingNode(root, 'root', (n) => n.testID === event.testID);
        return {
          type: 'scroll',
          targetId: event.testID,
          nodePath: match?.nodePath,
          deltaY: event.deltaY,
        };
      }
      if (typeof event.x === 'number' && typeof event.y === 'number') {
        const hit = hitTestAndroidScene(root, event.x, event.y, 'scroll');
        if (hit) {
          return {
            type: 'scroll',
            targetId: hit.testID,
            nodePath: hit.nodePath,
            deltaY: event.deltaY,
          };
        }
      }
      const firstScroll = findFirstMatchingNode(root, 'root', isScrollableNode);
      if (!firstScroll) return null;
      return {
        type: 'scroll',
        targetId: firstScroll.testID,
        nodePath: firstScroll.nodePath,
        deltaY: event.deltaY,
      };
    }

    return null;
  }
}
