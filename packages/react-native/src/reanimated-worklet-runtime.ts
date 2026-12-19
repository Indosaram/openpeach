/**
 * @openpeach/react-native — Host Coordinator for Bun Worker + SharedArrayBuffer Worklets
 *
 * Manages:
 *   1. Lock-free `OPSV` `SharedArrayBuffer` shared between the main thread, dedicated
 *      Bun `Worker`, and `native/compositor/` via zero-copy `bun:ffi` pointer.
 *   2. Spawning, messaging, exception capture, and deterministic teardown (`dispose()`)
 *      of the dedicated Bun `Worker` running arbitrary JS worklet closures.
 */

import {
  OP_COMP_SV_HEADER_BYTES,
  OP_COMP_SV_MAGIC,
  OP_COMP_SV_VERSION,
  type NativeCompositorSession,
} from '../../core/src/compositor-ffi.ts';
import type { SharedValue } from './runtime/reanimated.ts';

const HEADER_I32_SEQLOCK = 4;
const HEADER_I32_WRITE_COUNT = 5;
const HEADER_F64_TIMESTAMP = 3;
const SLOTS_F64_OFFSET = 4; // byte offset 32

export interface WorkletRegistrationOptions {
  id?: string;
  inputSlots?: number[];
  outputSlots: number[];
  captured?: Record<string, number | string | boolean | number[]>;
}

export interface WorkletStepArgs {
  frameTimeSec: number;
  dtMs?: number;
  frameIndex?: number;
}

export interface WorkletStepResult {
  ok: boolean;
  workletId?: string;
  values?: number[];
  error?: string;
  errors?: Array<{ workletId: string; error: string }>;
}

export interface WorkletErrorRecord {
  workletId: string;
  message: string;
  timestampMs: number;
}

export class ReanimatedWorkletRuntime {
  readonly capacity: number;
  readonly sab: SharedArrayBuffer;
  private readonly u8: Uint8Array;
  private readonly i32: Int32Array;
  private readonly f64: Float64Array;

  private worker: Worker | null = null;
  private workerError: Error | null = null;
  private disposed = false;
  private nextSlot = 0;
  private nextReqId = 1;
  private nextWorkletId = 1;

  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  private readonly errors: WorkletErrorRecord[] = [];
  private readonly svSlotMap = new WeakMap<SharedValue<any>, number>();
  private readonly svUnsubs: Array<() => void> = [];
  private attachedSession: NativeCompositorSession | null = null;
  private initPromise: Promise<void>;

  constructor(capacity = 256) {
    this.capacity = Math.max(16, Math.trunc(capacity));
    const byteLength = OP_COMP_SV_HEADER_BYTES + this.capacity * 8;
    this.sab = new SharedArrayBuffer(byteLength);
    this.u8 = new Uint8Array(this.sab);
    this.i32 = new Int32Array(this.sab);
    this.f64 = new Float64Array(this.sab);

    // Initialize OPSV header
    this.i32[0] = OP_COMP_SV_MAGIC;
    this.i32[1] = OP_COMP_SV_VERSION;
    this.i32[2] = this.capacity;
    this.i32[3] = 0;
    this.i32[HEADER_I32_SEQLOCK] = 0;
    this.i32[HEADER_I32_WRITE_COUNT] = 0;
    this.f64[HEADER_F64_TIMESTAMP] = 0;

    const workerUrl = new URL('./reanimated-worklet-worker.ts', import.meta.url).href;
    this.worker = new Worker(workerUrl);

    this.worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'workletError') {
        this.errors.push({
          workletId: String(msg.workletId ?? ''),
          message: String(msg.message ?? 'Unknown worklet error'),
          timestampMs: performance.now(),
        });
        return;
      }
      const reqId = typeof msg.reqId === 'number' ? msg.reqId : undefined;
      if (reqId !== undefined) {
        const entry = this.pending.get(reqId);
        if (entry) {
          this.pending.delete(reqId);
          entry.resolve(msg);
        }
      }
    };

    this.worker.onerror = (ev: ErrorEvent) => {
      const message = ev.message || 'Worker runtime error';
      this.errors.push({
        workletId: '__worker__',
        message,
        timestampMs: performance.now(),
      });
      const err = new Error(`Reanimated worklet worker error: ${message}`);
      this.workerError = err;
      const failedWorker = this.worker;
      this.worker = null;
      if (failedWorker) {
        try {
          failedWorker.terminate();
        } catch {
          // ignore terminate errors on crashed worker
        }
      }
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
    };

    this.initPromise = this.sendRequest({
      type: 'init',
      sab: this.sab,
      capacity: this.capacity,
    }).then((res) => {
      if (!res?.ok) {
        throw new Error(`Failed to initialize Reanimated worklet worker: ${res?.error ?? 'unknown'}`);
      }
    });
  }

  private sendRequest(payload: Record<string, unknown>): Promise<any> {
    if (this.workerError) {
      return Promise.reject(this.workerError);
    }
    if (this.disposed || !this.worker) {
      return Promise.reject(new Error('ReanimatedWorkletRuntime has been disposed'));
    }
    const reqId = this.nextReqId++;
    return new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      try {
        this.worker!.postMessage({ ...payload, reqId });
      } catch (err) {
        this.pending.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async ready(): Promise<void> {
    await this.initPromise;
  }

  /** Returns the raw Uint8Array view over the OPSV SharedArrayBuffer for FFI attachment. */
  getBufferView(): Uint8Array {
    return this.u8;
  }

  allocateSlot(initialValue = 0): number {
    if (this.nextSlot >= this.capacity) {
      throw new Error(`SharedArrayBuffer slot capacity (${this.capacity}) exceeded`);
    }
    const slot = this.nextSlot++;
    this.writeSlot(slot, initialValue);
    return slot;
  }

  bindSharedValue(sv: SharedValue<number>): number {
    const existing = this.svSlotMap.get(sv);
    if (existing !== undefined) return existing;
    const initial = typeof sv.value === 'number' && Number.isFinite(sv.value) ? sv.value : 0;
    const slot = this.allocateSlot(initial);
    this.svSlotMap.set(sv, slot);
    const unsub = sv.addListener((val) => {
      if (typeof val === 'number' && Number.isFinite(val)) {
        this.writeSlot(slot, val);
      }
    });
    this.svUnsubs.push(unsub);
    return slot;
  }

  getSlotForSharedValue(sv: SharedValue<any>): number | undefined {
    return this.svSlotMap.get(sv);
  }

  writeSlot(slot: number, value: number): void {
    if (slot < 0 || slot >= this.capacity || !Number.isFinite(value)) return;
    Atomics.add(this.i32, HEADER_I32_SEQLOCK, 1);
    try {
      this.f64[SLOTS_F64_OFFSET + slot] = value;
      this.f64[HEADER_F64_TIMESTAMP] = performance.now();
    } finally {
      Atomics.add(this.i32, HEADER_I32_SEQLOCK, 1);
      Atomics.add(this.i32, HEADER_I32_WRITE_COUNT, 1);
    }
  }

  readSlot(slot: number): number {
    if (slot < 0 || slot >= this.capacity) return 0;
    for (let attempt = 0; attempt < 64; attempt++) {
      const seq1 = Atomics.load(this.i32, HEADER_I32_SEQLOCK);
      if ((seq1 & 1) !== 0) continue;
      const val = this.f64[SLOTS_F64_OFFSET + slot] ?? 0;
      const seq2 = Atomics.load(this.i32, HEADER_I32_SEQLOCK);
      if (seq1 === seq2) return val;
    }
    return this.f64[SLOTS_F64_OFFSET + slot] ?? 0;
  }

  getWriteCount(): number {
    return Atomics.load(this.i32, HEADER_I32_WRITE_COUNT);
  }

  async registerWorklet(
    workletFnOrSource: Function | string,
    options: WorkletRegistrationOptions
  ): Promise<string> {
    await this.ready();
    const id = options.id ?? `worklet_${this.nextWorkletId++}`;
    const source =
      typeof workletFnOrSource === 'function'
        ? workletFnOrSource.toString()
        : String(workletFnOrSource);
    const res = await this.sendRequest({
      type: 'register',
      id,
      source,
      inputSlots: options.inputSlots ?? [],
      outputSlots: options.outputSlots,
      captured: options.captured ?? {},
    });
    if (!res?.ok) {
      throw new Error(`Worklet registration failed for ${id}: ${res?.error ?? 'unknown'}`);
    }
    return id;
  }

  async stepWorklet(workletId: string, args: WorkletStepArgs): Promise<WorkletStepResult> {
    await this.ready();
    const res = await this.sendRequest({
      type: 'step',
      workletId,
      frameTimeSec: args.frameTimeSec,
      dtMs: args.dtMs ?? 1000 / 120,
      frameIndex: args.frameIndex ?? 0,
    });
    return {
      ok: Boolean(res?.ok),
      workletId,
      values: Array.isArray(res?.values) ? res.values : undefined,
      error: typeof res?.error === 'string' ? res.error : undefined,
    };
  }

  async stepAll(args: WorkletStepArgs): Promise<WorkletStepResult> {
    await this.ready();
    const res = await this.sendRequest({
      type: 'stepAll',
      frameTimeSec: args.frameTimeSec,
      dtMs: args.dtMs ?? 1000 / 120,
      frameIndex: args.frameIndex ?? 0,
    });
    return {
      ok: Boolean(res?.ok),
      errors: Array.isArray(res?.errors) ? res.errors : [],
    };
  }

  async cancelWorklet(workletId?: string): Promise<void> {
    await this.ready();
    await this.sendRequest({
      type: 'cancel',
      workletId,
    });
  }

  async ping(): Promise<boolean> {
    if (this.disposed || !this.worker) return false;
    await this.ready();
    const res = await this.sendRequest({ type: 'ping' });
    return Boolean(res?.ok && res?.alive);
  }

  attachToCompositor(session: NativeCompositorSession): void {
    session.attachSharedValues(this.u8);
    this.attachedSession = session;
  }

  detachFromCompositor(): void {
    if (this.attachedSession && !this.attachedSession.isDestroyed) {
      this.attachedSession.detachSharedValues();
    }
    this.attachedSession = null;
  }

  getErrors(): WorkletErrorRecord[] {
    return [...this.errors];
  }

  clearErrors(): void {
    this.errors.length = 0;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    for (const unsub of this.svUnsubs) {
      unsub();
    }
    this.svUnsubs.length = 0;

    this.detachFromCompositor();

    const w = this.worker;
    this.worker = null;

    for (const entry of this.pending.values()) {
      entry.reject(new Error('ReanimatedWorkletRuntime disposed'));
    }
    this.pending.clear();

    if (w) {
      try {
        w.terminate();
      } catch {
        // Ignore already-terminated worker
      }
    }
  }
}
