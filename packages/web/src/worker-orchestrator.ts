/**
 * @openpeach/web — 4-Context Browser Worker Orchestrator
 *
 * Coordinates the 4-context execution topology:
 *   Host Page ↔ Tenant Worker ↔ Shell Worker ↔ Compositor Worker
 *
 * Features:
 * - Direct `MessageChannel` links between Tenant ↔ Shell and Shell ↔ Compositor
 * - `SharedArrayBuffer` (`Float64Array`) feature detection with COOP/COEP checks
 *   and transparent postMessage fallback when unisolated
 * - WebGPU Graphite surface preference check (`probeWebGpuGraphiteSupport`)
 * - Rate-limited microtask backpressure coalescing stats (`getBackpressureStats`)
 * - Graceful single-thread fallback when Web Workers are unavailable (e.g. unit tests)
 * - Clean, idempotent teardown (`dispose`)
 *
 * Pure browser-safe TypeScript, zero external dependencies.
 */

import type { WorkerDebugState } from './test-bridge.ts';

export const WORKER_SAB_SLOTS = {
  SEQLOCK: 0,
  FRAME_NUMBER: 1,
  SCROLL_OFFSET_Y: 2,
  SCROLL_VELOCITY_Y: 3,
  SCROLL_SETTLED: 4,
  KEYBOARD_VISIBLE: 5,
  KEYBOARD_HEIGHT: 6,
  GESTURE_STATE_CODE: 7,
  ACTIVE_ANIMATIONS: 8,
  LAST_COMMIT_ID: 9,
  TIMESTAMP_MS: 10,
  ANIM_VALUE_0: 11,
  ANIM_VALUE_1: 12,
  ANIM_VALUE_2: 13,
  ANIM_VALUE_3: 14,
  ANIM_VALUE_4: 15,
  ANIM_VALUE_5: 16,
  LENGTH: 17,
} as const;

export const WORKER_GESTURE_CODE: Readonly<Record<string, number>> = {
  none: 0,
  tap: 1,
  pan: 2,
  scroll: 3,
  swipe: 4,
  edgeBack: 5,
  longPress: 6,
};

export const DEFAULT_BACKPRESSURE_THRESHOLD = 600;
export const DEFAULT_BACKPRESSURE_WINDOW_MS = 100;

export interface SharedArrayBufferSupport {
  supported: boolean;
  crossOriginIsolated: boolean;
  reason: string;
}

export interface WebGpuGraphiteSupport {
  preferredBackend: 'webgpu-graphite' | 'webgl2-ganesh' | 'canvas2d-sw';
  webgpuSupported: boolean;
  graphiteEligible: boolean;
  adapterInfo: Record<string, unknown> | null;
  reason: string;
}

export interface BackpressureStats {
  threshold: number;
  windowMs: number;
  windowCount: number;
  pendingCoalesced: number;
  totalSent: number;
  immediateSent: number;
  coalescedBatches: number;
  coalescedMessages: number;
  maxBatchSize: number;
  droppedCount: number;
}

export interface SharedNumericStateSnapshot {
  source: 'shared-array-buffer' | 'post-message';
  frameNumber: number;
  scrollOffsetY: number;
  scrollVelocityY: number;
  scrollSettled: boolean;
  keyboardVisible: boolean;
  keyboardHeight: number;
  gestureStateCode: number;
  activeAnimations: number;
  lastCommitId: number;
  timestampMs: number;
}

export interface WorkerLike {
  onmessage: ((event: { data: any; ports?: readonly any[] }) => void) | null;
  onerror?: ((event: any) => void) | null;
  postMessage(message: any, transfer?: any[]): void;
  terminate(): void;
}

export interface MessagePortLike {
  onmessage: ((event: { data: any }) => void) | null;
  postMessage(message: any, transfer?: any[]): void;
  start?(): void;
  close(): void;
}

export interface MessageChannelLike {
  port1: MessagePortLike;
  port2: MessagePortLike;
}

export interface WorkerOrchestratorOptions {
  tenantWorkerUrl?: string;
  shellWorkerUrl?: string;
  compositorWorkerUrl?: string;
  /** Optional custom factory for tests or custom bundling. */
  createWorker?: (url: string, role: 'tenant' | 'shell' | 'compositor') => WorkerLike;
  /** Optional custom MessageChannel constructor for tests. */
  createMessageChannel?: () => MessageChannelLike;
  /** Force single-thread fallback even if global Worker exists. */
  forceFallback?: boolean;
  /** Allow SharedArrayBuffer even when `crossOriginIsolated` is false (e.g. Bun tests). */
  allowUnisolatedSabForTest?: boolean;
  /** If true, transfer compositor MessageChannel port directly into compositor worker. */
  compositorDirectPort?: boolean;
  /** Backpressure threshold (default 600 msgs per windowMs). */
  backpressureThreshold?: number;
  /** Backpressure sliding window in ms (default 100ms). */
  backpressureWindowMs?: number;
  /** Optional callback receiving composited frames in fallback or relay mode. */
  onCompositorRender?: (payload: any) => void;
  /** Optional callback receiving shell/tenant events. */
  onEvent?: (source: 'tenant' | 'shell' | 'compositor', msg: any) => void;
  /** Injectable clock for deterministic testing. */
  now?: () => number;
}

/**
 * Detects whether `SharedArrayBuffer` can safely be allocated and shared with workers.
 */
export function detectSharedArrayBufferSupport(env?: {
  crossOriginIsolated?: boolean;
  hasSharedArrayBuffer?: boolean;
  allowUnisolatedForTest?: boolean;
}): SharedArrayBufferSupport {
  const hasSab =
    env?.hasSharedArrayBuffer !== undefined
      ? env.hasSharedArrayBuffer
      : typeof SharedArrayBuffer !== 'undefined';
  const isolated =
    env?.crossOriginIsolated !== undefined
      ? env.crossOriginIsolated
      : Boolean((globalThis as Record<string, any>).crossOriginIsolated);

  if (!hasSab) {
    return {
      supported: false,
      crossOriginIsolated: isolated,
      reason: 'SharedArrayBuffer is not available in this runtime',
    };
  }
  if (!isolated && !env?.allowUnisolatedForTest) {
    return {
      supported: false,
      crossOriginIsolated: false,
      reason: 'COOP/COEP crossOriginIsolated is false; falling back to postMessage sync',
    };
  }
  return {
    supported: true,
    crossOriginIsolated: isolated,
    reason: isolated
      ? 'SharedArrayBuffer available under crossOriginIsolated COOP/COEP'
      : 'SharedArrayBuffer enabled via test override',
  };
}

/**
 * Checks whether the browser supports WebGPU suitable for Skia Graphite surface rendering,
 * falling back cleanly to WebGL2 Ganesh or Canvas2D software.
 */
export async function probeWebGpuGraphiteSupport(nav?: {
  gpu?: {
    requestAdapter?: (opts?: Record<string, unknown>) => Promise<any>;
  };
  hasOffscreenCanvas?: boolean;
  hasWebGL2?: boolean;
}): Promise<WebGpuGraphiteSupport> {
  const hostNav =
    nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as Record<string, any>) : {});
  const gpu = hostNav?.gpu;

  if (gpu && typeof gpu.requestAdapter === 'function') {
    try {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter) {
        let info: Record<string, unknown> | null = null;
        if (adapter.info && typeof adapter.info === 'object') {
          info = {
            vendor: adapter.info.vendor ?? null,
            architecture: adapter.info.architecture ?? null,
            device: adapter.info.device ?? null,
            description: adapter.info.description ?? null,
          };
        } else if (typeof adapter.requestAdapterInfo === 'function') {
          try {
            const rawInfo = await adapter.requestAdapterInfo();
            if (rawInfo && typeof rawInfo === 'object') {
              info = {
                vendor: rawInfo.vendor ?? null,
                architecture: rawInfo.architecture ?? null,
                device: rawInfo.device ?? null,
                description: rawInfo.description ?? null,
              };
            }
          } catch {
            // Optional adapter info unavailable
          }
        }

        const isFallbackAdapter = Boolean(adapter.isFallbackAdapter);
        const maxTexDim =
          typeof adapter.limits?.maxTextureDimension2D === 'number'
            ? adapter.limits.maxTextureDimension2D
            : 8192;
        const graphiteEligible = !isFallbackAdapter && maxTexDim >= 4096;

        return {
          preferredBackend: graphiteEligible ? 'webgpu-graphite' : 'webgl2-ganesh',
          webgpuSupported: true,
          graphiteEligible,
          adapterInfo: info,
          reason: graphiteEligible
            ? 'Hardware WebGPU adapter eligible for Skia Graphite surface'
            : 'WebGPU adapter is software/constrained; preferring WebGL2 Ganesh',
        };
      }
    } catch (err) {
      return {
        preferredBackend: 'webgl2-ganesh',
        webgpuSupported: false,
        graphiteEligible: false,
        adapterInfo: null,
        reason: `WebGPU adapter request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const hasWebGL2 =
    nav?.hasWebGL2 !== undefined
      ? nav.hasWebGL2
      : typeof WebGL2RenderingContext !== 'undefined';

  return {
    preferredBackend: hasWebGL2 ? 'webgl2-ganesh' : 'canvas2d-sw',
    webgpuSupported: false,
    graphiteEligible: false,
    adapterInfo: null,
    reason: hasWebGL2
      ? 'WebGPU unavailable; using WebGL2 Ganesh fallback'
      : 'Neither WebGPU nor WebGL2 detected; using Canvas2D software fallback',
  };
}

/**
 * Creates a lightweight in-process MessageChannel pair that behaves deterministically
 * in both browser and headless JS environments.
 */
export function createInProcessMessageChannel(): MessageChannelLike {
  let closed = false;
  const queue1: any[] = [];
  const queue2: any[] = [];
  let handler1: ((event: { data: any }) => void) | null = null;
  let handler2: ((event: { data: any }) => void) | null = null;
  let draining1 = false;
  let draining2 = false;

  function drain1(): void {
    if (draining1 || closed) return;
    draining1 = true;
    try {
      while (!closed && handler1 && queue1.length > 0) {
        const next = queue1.shift();
        handler1({ data: next });
      }
    } finally {
      draining1 = false;
    }
  }

  function drain2(): void {
    if (draining2 || closed) return;
    draining2 = true;
    try {
      while (!closed && handler2 && queue2.length > 0) {
        const next = queue2.shift();
        handler2({ data: next });
      }
    } finally {
      draining2 = false;
    }
  }

  const port1: MessagePortLike = {
    get onmessage() {
      return handler1;
    },
    set onmessage(fn: ((event: { data: any }) => void) | null) {
      handler1 = typeof fn === 'function' ? fn : null;
      if (handler1 && queue1.length > 0) {
        drain1();
      }
    },
    start() {
      if (handler1 && queue1.length > 0) {
        drain1();
      }
    },
    postMessage(data) {
      if (closed) return;
      if (handler2 && !draining2 && queue2.length === 0) {
        draining2 = true;
        try {
          handler2({ data });
        } finally {
          draining2 = false;
        }
        if (!closed && queue2.length > 0) {
          drain2();
        }
      } else {
        queue2.push(data);
        if (handler2 && !draining2) {
          drain2();
        }
      }
    },
    close() {
      closed = true;
      handler1 = null;
      handler2 = null;
      queue1.length = 0;
      queue2.length = 0;
    },
  };

  const port2: MessagePortLike = {
    get onmessage() {
      return handler2;
    },
    set onmessage(fn: ((event: { data: any }) => void) | null) {
      handler2 = typeof fn === 'function' ? fn : null;
      if (handler2 && queue2.length > 0) {
        drain2();
      }
    },
    start() {
      if (handler2 && queue2.length > 0) {
        drain2();
      }
    },
    postMessage(data) {
      if (closed) return;
      if (handler1 && !draining1 && queue1.length === 0) {
        draining1 = true;
        try {
          handler1({ data });
        } finally {
          draining1 = false;
        }
        if (!closed && queue1.length > 0) {
          drain1();
        }
      } else {
        queue1.push(data);
        if (handler1 && !draining1) {
          drain1();
        }
      }
    },
    close() {
      port1.close();
    },
  };

  return { port1, port2 };
}

/**
 * Coordinates Host Page ↔ Tenant Worker ↔ Shell Worker ↔ Compositor Worker
 * with direct MessageChannels, rate-limited microtask backpressure coalescing,
 * optional SharedArrayBuffer numeric telemetry, and single-thread fallback.
 */
export class WorkerOrchestrator {
  private readonly mode: 'workers' | 'single-thread-fallback';
  private readonly sabSupport: SharedArrayBufferSupport;
  private readonly threshold: number;
  private readonly windowMs: number;
  private readonly nowFn: () => number;
  private readonly onCompositorRender?: (payload: any) => void;
  private readonly onEvent?: (source: 'tenant' | 'shell' | 'compositor', msg: any) => void;

  private sharedBuffer: SharedArrayBuffer | null = null;
  private sharedView: Float64Array | null = null;
  private sharedSeqView: Int32Array | null = null;

  private tenantWorker: WorkerLike | null = null;
  private shellWorker: WorkerLike | null = null;
  private compositorWorker: WorkerLike | null = null;
  private openPorts: MessagePortLike[] = [];

  // Fallback / mirrored runtime state
  private fallbackTenantToShell: MessageChannelLike | null = null;
  private fallbackShellToCompositor: MessageChannelLike | null = null;
  private windowTimestamps: number[] = [];
  private coalesceQueue: any[] = [];
  private microtaskScheduled = false;
  private isFlushing = false;
  private requestingTenantStats = false;

  private backpressureStats: BackpressureStats;
  private framesRendered = 0;
  private commitSeq = 0;
  private disposed = false;
  private webgpuSupport: WebGpuGraphiteSupport = {
    preferredBackend: 'webgl2-ganesh',
    webgpuSupported: false,
    graphiteEligible: false,
    adapterInfo: null,
    reason: 'Not probed yet',
  };

  private lastNumericState: SharedNumericStateSnapshot = {
    source: 'post-message',
    frameNumber: 0,
    scrollOffsetY: 0,
    scrollVelocityY: 0,
    scrollSettled: true,
    keyboardVisible: false,
    keyboardHeight: 0,
    gestureStateCode: 0,
    activeAnimations: 0,
    lastCommitId: 0,
    timestampMs: 0,
  };

  private workerStates: Record<string, { state: string; messagesProcessed: number }> = {
    tenant: { state: 'initializing', messagesProcessed: 0 },
    shell: { state: 'initializing', messagesProcessed: 0 },
    compositor: { state: 'initializing', messagesProcessed: 0 },
  };

  private shellScrollOffsetY = 0;
  private shellScrollVelocityY = 0;
  private shellScrollSettled = true;
  private shellKeyboardVisible = false;
  private shellKeyboardHeight = 0;
  private shellGestureCode = 0;
  private shellActiveAnimations = 0;
  private shellLastCommitId = 0;

  constructor(opts: WorkerOrchestratorOptions = {}) {
    this.threshold =
      typeof opts.backpressureThreshold === 'number' && opts.backpressureThreshold > 0
        ? opts.backpressureThreshold
        : DEFAULT_BACKPRESSURE_THRESHOLD;
    this.windowMs =
      typeof opts.backpressureWindowMs === 'number' && opts.backpressureWindowMs > 0
        ? opts.backpressureWindowMs
        : DEFAULT_BACKPRESSURE_WINDOW_MS;
    this.nowFn = opts.now ?? (() => Date.now());
    this.onCompositorRender = opts.onCompositorRender;
    this.onEvent = opts.onEvent;

    this.backpressureStats = {
      threshold: this.threshold,
      windowMs: this.windowMs,
      windowCount: 0,
      pendingCoalesced: 0,
      totalSent: 0,
      immediateSent: 0,
      coalescedBatches: 0,
      coalescedMessages: 0,
      maxBatchSize: 0,
      droppedCount: 0,
    };

    this.sabSupport = detectSharedArrayBufferSupport({
      allowUnisolatedForTest: opts.allowUnisolatedSabForTest,
    });
    if (this.sabSupport.supported) {
      this.sharedBuffer = new SharedArrayBuffer(WORKER_SAB_SLOTS.LENGTH * 8);
      this.sharedSeqView = new Int32Array(this.sharedBuffer, 0, 2);
      this.sharedView = new Float64Array(this.sharedBuffer);
      this.lastNumericState.source = 'shared-array-buffer';
    }

    const canUseWorkers =
      !opts.forceFallback &&
      (typeof opts.createWorker === 'function' || typeof Worker !== 'undefined');

    if (canUseWorkers) {
      this.mode = 'workers';
      this.initWorkerTopology(opts);
    } else {
      this.mode = 'single-thread-fallback';
      this.initFallbackTopology(opts);
    }
  }

  private initWorkerTopology(opts: WorkerOrchestratorOptions): void {
    const makeWorker =
      opts.createWorker ??
      ((url: string) => new Worker(url) as unknown as WorkerLike);
    const makeChannel =
      opts.createMessageChannel ??
      (() =>
        typeof MessageChannel !== 'undefined'
          ? (new MessageChannel() as unknown as MessageChannelLike)
          : createInProcessMessageChannel());

    const tenantUrl = opts.tenantWorkerUrl ?? './tenant-worker.js';
    const shellUrl = opts.shellWorkerUrl ?? './shell-worker.js';
    const compositorUrl = opts.compositorWorkerUrl ?? './compositor-worker.js';

    this.tenantWorker = makeWorker(tenantUrl, 'tenant');
    this.shellWorker = makeWorker(shellUrl, 'shell');
    this.compositorWorker = makeWorker(compositorUrl, 'compositor');

    // Channel 1: Direct Tenant ↔ Shell
    const tenantShellChannel = makeChannel();
    this.openPorts.push(tenantShellChannel.port1, tenantShellChannel.port2);

    // Channel 2: Direct Shell ↔ Compositor (or direct port relay into compositor.postMessage)
    const shellCompositorChannel = makeChannel();
    this.openPorts.push(shellCompositorChannel.port1, shellCompositorChannel.port2);

    this.tenantWorker.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      this.workerStates.tenant!.messagesProcessed += 1;
      if (msg.type === 'tenant_ready') this.workerStates.tenant!.state = 'ready';
      if (msg.type === 'tenant_stats' && msg.stats) {
        this.backpressureStats = {
          threshold: msg.stats.threshold ?? this.backpressureStats.threshold,
          windowMs: msg.stats.windowMs ?? this.backpressureStats.windowMs,
          windowCount: msg.stats.windowCount ?? this.backpressureStats.windowCount,
          pendingCoalesced: msg.stats.pendingCoalesced ?? this.backpressureStats.pendingCoalesced,
          totalSent: msg.stats.totalSent ?? this.backpressureStats.totalSent,
          immediateSent: msg.stats.immediateSent ?? this.backpressureStats.immediateSent,
          coalescedBatches: msg.stats.coalescedBatches ?? this.backpressureStats.coalescedBatches,
          coalescedMessages: msg.stats.coalescedMessages ?? this.backpressureStats.coalescedMessages,
          maxBatchSize: msg.stats.maxBatchSize ?? this.backpressureStats.maxBatchSize,
          droppedCount: msg.stats.droppedCount ?? this.backpressureStats.droppedCount,
        };
      }
      this.onEvent?.('tenant', msg);
    };

    this.shellWorker.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      this.workerStates.shell!.messagesProcessed += 1;
      if (msg.type === 'shell_ready') this.workerStates.shell!.state = 'ready';
      if (msg.type === 'shell_state_sync' && msg.state) {
        const gestureStateCode =
          typeof msg.state.gestureStateCode === 'number' && Number.isFinite(msg.state.gestureStateCode)
            ? msg.state.gestureStateCode
            : typeof msg.state.gestureWinner === 'string' &&
                Object.prototype.hasOwnProperty.call(WORKER_GESTURE_CODE, msg.state.gestureWinner)
              ? WORKER_GESTURE_CODE[msg.state.gestureWinner]!
              : 0;
        this.lastNumericState = {
          source: 'post-message',
          frameNumber: msg.state.frameNumber ?? 0,
          scrollOffsetY: msg.state.scrollOffsetY ?? 0,
          scrollVelocityY: msg.state.scrollVelocityY ?? 0,
          scrollSettled: Boolean(msg.state.scrollSettled),
          keyboardVisible: Boolean(msg.state.keyboardVisible),
          keyboardHeight: msg.state.keyboardHeight ?? 0,
          gestureStateCode,
          activeAnimations: msg.state.activeAnimations ?? 0,
          lastCommitId: msg.state.lastCommitId ?? 0,
          timestampMs: msg.state.timestampMs ?? this.nowFn(),
        };
      }
      if (msg.type === 'shell_compositor_render' && msg.payload) {
        if (this.compositorWorker) {
          this.compositorWorker.postMessage(msg.payload);
        } else {
          this.framesRendered += 1;
        }
        this.onCompositorRender?.(msg.payload);
      }
      this.onEvent?.('shell', msg);
    };

    if (this.compositorWorker) {
      this.compositorWorker.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg || typeof msg !== 'object') return;
        this.workerStates.compositor!.messagesProcessed += 1;
        if (msg.type === 'ready') this.workerStates.compositor!.state = 'ready';
        if (msg.type === 'render_done') this.framesRendered += 1;
        this.onEvent?.('compositor', msg);
      };
    }

    // Wire Tenant ↔ Shell directly
    this.tenantWorker.postMessage(
      { type: 'init', threshold: this.threshold, windowMs: this.windowMs }
    );
    this.tenantWorker.postMessage(
      { type: 'bind_shell_port', port: tenantShellChannel.port1 },
      [tenantShellChannel.port1]
    );

    this.shellWorker.postMessage({
      type: 'init',
      sharedBuffer: this.sharedBuffer,
    });
    this.shellWorker.postMessage(
      { type: 'bind_tenant_port', port: tenantShellChannel.port2 },
      [tenantShellChannel.port2]
    );
    this.shellWorker.postMessage(
      { type: 'bind_compositor_port', port: shellCompositorChannel.port1 },
      [shellCompositorChannel.port1]
    );

    if (opts.compositorDirectPort && this.compositorWorker) {
      this.compositorWorker.postMessage(
        { type: 'bind_shell_port', port: shellCompositorChannel.port2 },
        [shellCompositorChannel.port2]
      );
    } else if (this.compositorWorker) {
      shellCompositorChannel.port2.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg) return;
        this.compositorWorker?.postMessage(msg);
        if (msg.type === 'render') {
          this.onCompositorRender?.(msg);
        }
      };
      shellCompositorChannel.port2.start?.();
    } else {
      shellCompositorChannel.port2.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg) return;
        if (msg.type === 'render') {
          this.framesRendered += 1;
          this.onCompositorRender?.(msg);
        }
      };
      shellCompositorChannel.port2.start?.();
    }

    this.workerStates.tenant!.state = 'running';
    this.workerStates.shell!.state = 'running';
    this.workerStates.compositor!.state = 'running';
  }

  private initFallbackTopology(opts: WorkerOrchestratorOptions): void {
    const makeChannel = opts.createMessageChannel ?? createInProcessMessageChannel;
    this.fallbackTenantToShell = makeChannel();
    this.fallbackShellToCompositor = makeChannel();
    this.openPorts.push(
      this.fallbackTenantToShell.port1,
      this.fallbackTenantToShell.port2,
      this.fallbackShellToCompositor.port1,
      this.fallbackShellToCompositor.port2
    );

    // Shell receives direct messages (or coalesced batches) from Tenant
    this.fallbackTenantToShell.port2.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || this.disposed) return;
      if (msg.type === 'tenant_batch' && Array.isArray(msg.messages)) {
        for (const inner of msg.messages) {
          this.processFallbackShellMessage(inner);
        }
      } else {
        this.processFallbackShellMessage(msg);
      }
    };
    this.fallbackTenantToShell.port2.start?.();

    // Compositor receives direct render commits from Shell
    this.fallbackShellToCompositor.port2.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || this.disposed) return;
      this.workerStates.compositor!.messagesProcessed += 1;
      if (msg.type === 'render') {
        this.framesRendered += 1;
        this.onCompositorRender?.(msg);
        this.onEvent?.('compositor', { type: 'render_done', frameNumber: msg.frameNumber });
      }
    };
    this.fallbackShellToCompositor.port2.start?.();

    this.workerStates.tenant!.state = 'ready';
    this.workerStates.shell!.state = 'ready';
    this.workerStates.compositor!.state = 'ready';
  }

  private processFallbackShellMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return;
    this.workerStates.shell!.messagesProcessed += 1;
    if (msg.type === 'scene_commit') {
      this.shellLastCommitId = typeof msg.commitId === 'number' ? msg.commitId : this.shellLastCommitId + 1;
      const frameNumber = this.framesRendered + 1;
      this.writeFallbackNumericState(frameNumber);
      this.fallbackShellToCompositor?.port1.postMessage({
        type: 'render',
        scene: msg.scene,
        damageRects: msg.damageRects ?? [],
        frameNumber,
        commitId: this.shellLastCommitId,
      });
      return;
    }
    this.onEvent?.('shell', msg);
  }

  private writeFallbackNumericState(frameNumber: number): void {
    const now = this.nowFn();
    if (this.sharedView && this.sharedSeqView) {
      const useAtomics = typeof Atomics !== 'undefined';
      const prevSeq = useAtomics ? Atomics.load(this.sharedSeqView, 0) : this.sharedSeqView[0]!;
      const writeSeq = ((prevSeq + 1) | 1) | 0;
      if (useAtomics) {
        Atomics.store(this.sharedSeqView, 0, writeSeq);
      } else {
        this.sharedSeqView[0] = writeSeq;
      }

      this.sharedView[WORKER_SAB_SLOTS.FRAME_NUMBER] = frameNumber;
      this.sharedView[WORKER_SAB_SLOTS.SCROLL_OFFSET_Y] = this.shellScrollOffsetY;
      this.sharedView[WORKER_SAB_SLOTS.SCROLL_VELOCITY_Y] = this.shellScrollVelocityY;
      this.sharedView[WORKER_SAB_SLOTS.SCROLL_SETTLED] = this.shellScrollSettled ? 1 : 0;
      this.sharedView[WORKER_SAB_SLOTS.KEYBOARD_VISIBLE] = this.shellKeyboardVisible ? 1 : 0;
      this.sharedView[WORKER_SAB_SLOTS.KEYBOARD_HEIGHT] = this.shellKeyboardHeight;
      this.sharedView[WORKER_SAB_SLOTS.GESTURE_STATE_CODE] = this.shellGestureCode;
      this.sharedView[WORKER_SAB_SLOTS.ACTIVE_ANIMATIONS] = this.shellActiveAnimations;
      this.sharedView[WORKER_SAB_SLOTS.LAST_COMMIT_ID] = this.shellLastCommitId;
      this.sharedView[WORKER_SAB_SLOTS.TIMESTAMP_MS] = now;

      const doneSeq = (writeSeq + 1) | 0;
      if (useAtomics) {
        Atomics.store(this.sharedSeqView, 0, doneSeq);
      } else {
        this.sharedSeqView[0] = doneSeq;
      }
      return;
    }
    this.lastNumericState = {
      source: 'post-message',
      frameNumber,
      scrollOffsetY: this.shellScrollOffsetY,
      scrollVelocityY: this.shellScrollVelocityY,
      scrollSettled: this.shellScrollSettled,
      keyboardVisible: this.shellKeyboardVisible,
      keyboardHeight: this.shellKeyboardHeight,
      gestureStateCode: this.shellGestureCode,
      activeAnimations: this.shellActiveAnimations,
      lastCommitId: this.shellLastCommitId,
      timestampMs: now,
    };
  }

  private pruneWindow(now: number): void {
    const cutoff = now - this.windowMs;
    let idx = 0;
    while (idx < this.windowTimestamps.length && this.windowTimestamps[idx]! <= cutoff) {
      idx += 1;
    }
    if (idx > 0) this.windowTimestamps.splice(0, idx);
  }

  private recordWindowTimestamp(now: number): void {
    this.windowTimestamps.push(now);
    const maxLen = this.threshold + 1;
    if (this.windowTimestamps.length > maxLen) {
      this.windowTimestamps.splice(0, this.windowTimestamps.length - maxLen);
    }
  }

  private dispatchViaBackpressure(payload: any): void {
    if (this.disposed) return;
    const now = this.nowFn();
    this.pruneWindow(now);
    this.backpressureStats.totalSent += 1;
    this.workerStates.tenant!.messagesProcessed += 1;

    if (
      !this.isFlushing &&
      this.coalesceQueue.length === 0 &&
      this.windowTimestamps.length < this.threshold
    ) {
      this.recordWindowTimestamp(now);
      this.backpressureStats.immediateSent += 1;
      this.backpressureStats.windowCount = this.windowTimestamps.length;
      this.isFlushing = true;
      try {
        this.fallbackTenantToShell?.port1.postMessage(payload);
      } finally {
        this.isFlushing = false;
      }
      if (!this.disposed && this.coalesceQueue.length > 0) {
        this.flushCoalesced();
      }
      return;
    }

    this.recordWindowTimestamp(now);
    this.coalesceQueue.push(payload);
    this.backpressureStats.windowCount = this.windowTimestamps.length;
    this.backpressureStats.pendingCoalesced = this.coalesceQueue.length;

    if (!this.microtaskScheduled && !this.isFlushing) {
      this.microtaskScheduled = true;
      queueMicrotask(() => {
        this.flushCoalesced();
      });
    }
  }

  flushCoalesced(): void {
    if (this.disposed) return;
    if (this.mode === 'workers' && this.tenantWorker) {
      this.tenantWorker.postMessage({ type: 'flush' });
      return;
    }
    this.microtaskScheduled = false;
    if (this.isFlushing || this.coalesceQueue.length === 0) return;
    this.isFlushing = true;
    try {
      while (!this.disposed && this.coalesceQueue.length > 0) {
        const batch = this.coalesceQueue.splice(0, this.coalesceQueue.length);
        this.backpressureStats.coalescedBatches += 1;
        this.backpressureStats.coalescedMessages += batch.length;
        this.backpressureStats.pendingCoalesced = this.coalesceQueue.length;
        if (batch.length > this.backpressureStats.maxBatchSize) {
          this.backpressureStats.maxBatchSize = batch.length;
        }
        this.fallbackTenantToShell?.port1.postMessage({
          type: 'tenant_batch',
          messages: batch,
          batchSize: batch.length,
          timestamp: this.nowFn(),
        });
      }
      this.backpressureStats.pendingCoalesced = this.coalesceQueue.length;
    } finally {
      this.isFlushing = false;
    }
  }

  /**
   * Submits a scene commit into the Tenant context, which routes through
   * the rate-limited microtask backpressure gate into Shell → Compositor.
   */
  commitScene(scene: unknown, damageRects: unknown[] = []): number {
    if (this.disposed) return -1;
    this.commitSeq += 1;
    if (this.mode === 'workers' && this.tenantWorker) {
      this.tenantWorker.postMessage({
        type: 'commit_scene',
        commitId: this.commitSeq,
        scene,
        damageRects,
      });
      return this.commitSeq;
    }
    this.dispatchViaBackpressure({
      type: 'scene_commit',
      commitId: this.commitSeq,
      scene,
      damageRects,
      timestamp: this.nowFn(),
    });
    return this.commitSeq;
  }

  /**
   * Sends a generic tenant app message through the Tenant → Shell backpressure gate.
   */
  sendTenantMessage(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    if (this.mode === 'workers' && this.tenantWorker) {
      this.tenantWorker.postMessage({ type: 'app_message', payload });
      return;
    }
    this.dispatchViaBackpressure(payload);
  }

  /**
   * Sends an OS chrome or scroll/gesture/tick command directly to Shell context.
   */
  postToShell(message: Record<string, unknown>): void {
    if (this.disposed) return;
    if (this.mode === 'workers' && this.shellWorker) {
      this.shellWorker.postMessage(message);
      return;
    }
    if (message.type === 'chrome_update' && message.patch && typeof message.patch === 'object') {
      const kb = (message.patch as Record<string, any>).keyboard;
      if (kb) {
        if (typeof kb.visible === 'boolean') this.shellKeyboardVisible = kb.visible;
        if (typeof kb.height === 'number') this.shellKeyboardHeight = kb.height;
      }
      this.writeFallbackNumericState(this.framesRendered);
    } else if (message.type === 'scroll_drag' && typeof message.deltaY === 'number') {
      this.shellScrollOffsetY += message.deltaY;
      this.shellScrollSettled = false;
      this.writeFallbackNumericState(this.framesRendered);
    }
    this.workerStates.shell!.messagesProcessed += 1;
    this.onEvent?.('shell', message);
  }

  /**
   * Probes WebGPU Graphite surface preference and caches the result for diagnostics.
   */
  async probeWebGpuGraphite(nav?: Parameters<typeof probeWebGpuGraphiteSupport>[0]): Promise<WebGpuGraphiteSupport> {
    this.webgpuSupport = await probeWebGpuGraphiteSupport(nav);
    return { ...this.webgpuSupport };
  }

  getMode(): 'workers' | 'single-thread-fallback' {
    return this.mode;
  }

  getSharedArrayBufferSupport(): SharedArrayBufferSupport {
    return { ...this.sabSupport };
  }

  getSharedBuffer(): SharedArrayBuffer | null {
    return this.sharedBuffer;
  }

  readSharedState(): SharedNumericStateSnapshot {
    if (this.sharedView && this.sharedSeqView) {
      const useAtomics = typeof Atomics !== 'undefined';
      const MAX_RETRIES = 64;
      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        const seqBefore = useAtomics
          ? Atomics.load(this.sharedSeqView, 0)
          : this.sharedSeqView[0]!;
        if ((seqBefore & 1) !== 0) {
          continue;
        }
        const snapshot: SharedNumericStateSnapshot = {
          source: 'shared-array-buffer',
          frameNumber: this.sharedView[WORKER_SAB_SLOTS.FRAME_NUMBER] ?? 0,
          scrollOffsetY: this.sharedView[WORKER_SAB_SLOTS.SCROLL_OFFSET_Y] ?? 0,
          scrollVelocityY: this.sharedView[WORKER_SAB_SLOTS.SCROLL_VELOCITY_Y] ?? 0,
          scrollSettled: (this.sharedView[WORKER_SAB_SLOTS.SCROLL_SETTLED] ?? 1) !== 0,
          keyboardVisible: (this.sharedView[WORKER_SAB_SLOTS.KEYBOARD_VISIBLE] ?? 0) !== 0,
          keyboardHeight: this.sharedView[WORKER_SAB_SLOTS.KEYBOARD_HEIGHT] ?? 0,
          gestureStateCode: this.sharedView[WORKER_SAB_SLOTS.GESTURE_STATE_CODE] ?? 0,
          activeAnimations: this.sharedView[WORKER_SAB_SLOTS.ACTIVE_ANIMATIONS] ?? 0,
          lastCommitId: this.sharedView[WORKER_SAB_SLOTS.LAST_COMMIT_ID] ?? 0,
          timestampMs: this.sharedView[WORKER_SAB_SLOTS.TIMESTAMP_MS] ?? 0,
        };
        const seqAfter = useAtomics
          ? Atomics.load(this.sharedSeqView, 0)
          : this.sharedSeqView[0]!;
        if (seqBefore === seqAfter) {
          this.lastNumericState = { ...snapshot };
          return snapshot;
        }
      }
      return { ...this.lastNumericState, source: 'shared-array-buffer' };
    }
    return { ...this.lastNumericState };
  }

  getBackpressureStats(): BackpressureStats {
    if (this.mode === 'workers' && this.tenantWorker && !this.disposed && !this.requestingTenantStats) {
      this.requestingTenantStats = true;
      try {
        this.tenantWorker.postMessage({ type: 'get_stats' });
      } finally {
        this.requestingTenantStats = false;
      }
    }
    if (this.mode === 'single-thread-fallback') {
      this.pruneWindow(this.nowFn());
    }
    return {
      ...this.backpressureStats,
      windowCount:
        this.mode === 'single-thread-fallback'
          ? this.windowTimestamps.length
          : this.backpressureStats.windowCount,
      pendingCoalesced:
        this.mode === 'single-thread-fallback'
          ? this.coalesceQueue.length
          : this.backpressureStats.pendingCoalesced,
    };
  }

  getDebugState(): WorkerDebugState {
    const bp = this.getBackpressureStats();
    return {
      mode: this.mode,
      topology: ['host', 'tenant', 'shell', 'compositor'],
      sharedArrayBuffer: {
        supported: this.sabSupport.supported,
        active: Boolean(this.sharedView),
        crossOriginIsolated: this.sabSupport.crossOriginIsolated,
      },
      webgpuGraphite: {
        preferredBackend: this.webgpuSupport.preferredBackend,
        webgpuSupported: this.webgpuSupport.webgpuSupported,
        graphiteEligible: this.webgpuSupport.graphiteEligible,
      },
      backpressure: {
        threshold: bp.threshold,
        windowMs: bp.windowMs,
        totalSent: bp.totalSent,
        immediateSent: bp.immediateSent,
        coalescedBatches: bp.coalescedBatches,
        coalescedMessages: bp.coalescedMessages,
        droppedCount: bp.droppedCount,
      },
      workers: {
        tenant: { ...this.workerStates.tenant! },
        shell: { ...this.workerStates.shell! },
        compositor: { ...this.workerStates.compositor! },
      },
      framesRendered: this.framesRendered,
    };
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.coalesceQueue.length = 0;
    this.windowTimestamps.length = 0;

    for (const port of this.openPorts) {
      try {
        port.onmessage = null;
        port.close();
      } catch {
        // Ignore close errors
      }
    }
    this.openPorts = [];

    const workers: Array<[string, WorkerLike | null]> = [
      ['tenant', this.tenantWorker],
      ['shell', this.shellWorker],
      ['compositor', this.compositorWorker],
    ];
    for (const [name, w] of workers) {
      if (w) {
        try {
          w.postMessage({ type: 'dispose' });
        } catch {
          // Ignore post-dispose errors
        }
        try {
          w.onmessage = null;
          w.terminate();
        } catch {
          // Ignore terminate errors
        }
      }
      this.workerStates[name]!.state = 'disposed';
    }

    this.tenantWorker = null;
    this.shellWorker = null;
    this.compositorWorker = null;
    this.fallbackTenantToShell = null;
    this.fallbackShellToCompositor = null;
    this.sharedSeqView = null;
    this.sharedView = null;
    this.sharedBuffer = null;
  }
}
