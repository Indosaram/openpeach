/**
 * @openpeach/react-native — Dedicated Bun Worker for Arbitrary Reanimated JS Worklets
 *
 * Executes arbitrary JS worklet closures off the main React thread and writes numeric
 * shared-value updates into a lock-free `SharedArrayBuffer` (`OPSV` header + `Float64Array`)
 * polled directly by `native/compositor/` at 120Hz.
 *
 * Runtime exceptions inside any worklet are caught cleanly without crashing the Worker
 * or corrupting the `SharedArrayBuffer` seqlock.
 */

interface WorkletWorkerScope {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage: (msg: unknown) => void;
  close: () => void;
}

const workerScope = globalThis as unknown as WorkletWorkerScope;

const OP_COMP_SV_MAGIC = 0x5653504f; // 'OPSV'
const OP_COMP_SV_VERSION = 1;
const HEADER_I32_SEQLOCK = 4;
const HEADER_I32_WRITE_COUNT = 5;
const HEADER_I32_FLAGS = 3;
const HEADER_F64_TIMESTAMP = 3;
const SLOTS_F64_OFFSET = 4; // byte offset 32

const FLAG_WORKER_READY = 1 << 0;
const FLAG_WORKLET_ERROR = 1 << 1;

const Extrapolation = {
  EXTEND: 'extend',
  CLAMP: 'clamp',
  IDENTITY: 'identity',
} as const;

function clamp(value: number, lower: number, upper: number): number {
  return Math.min(Math.max(value, lower), upper);
}

function interpolate(
  value: number,
  inputRange: readonly number[],
  outputRange: readonly number[],
  extrapolate: string | { extrapolateLeft?: string; extrapolateRight?: string } = 'extend'
): number {
  const n = Math.min(inputRange.length, outputRange.length);
  if (n === 0) return value;
  if (n === 1) return outputRange[0]!;
  const extLeft =
    typeof extrapolate === 'string' ? extrapolate : (extrapolate?.extrapolateLeft ?? 'extend');
  const extRight =
    typeof extrapolate === 'string' ? extrapolate : (extrapolate?.extrapolateRight ?? 'extend');

  if (value <= inputRange[0]!) {
    if (extLeft === 'clamp') return outputRange[0]!;
    if (extLeft === 'identity') return value;
    const span = inputRange[1]! - inputRange[0]!;
    if (span === 0) return outputRange[0]!;
    return outputRange[0]! + ((value - inputRange[0]!) / span) * (outputRange[1]! - outputRange[0]!);
  }
  if (value >= inputRange[n - 1]!) {
    if (extRight === 'clamp') return outputRange[n - 1]!;
    if (extRight === 'identity') return value;
    const span = inputRange[n - 1]! - inputRange[n - 2]!;
    if (span === 0) return outputRange[n - 1]!;
    return (
      outputRange[n - 2]! +
      ((value - inputRange[n - 2]!) / span) * (outputRange[n - 1]! - outputRange[n - 2]!)
    );
  }
  for (let i = 0; i < n - 1; i++) {
    if (value >= inputRange[i]! && value <= inputRange[i + 1]!) {
      const span = inputRange[i + 1]! - inputRange[i]!;
      if (span === 0) return outputRange[i + 1]!;
      return (
        outputRange[i]! + ((value - inputRange[i]!) / span) * (outputRange[i + 1]! - outputRange[i]!)
      );
    }
  }
  return outputRange[n - 1]!;
}

interface RegisteredWorklet {
  id: string;
  fn: (ctx: {
    inputs: number[];
    frameTimeSec: number;
    dtMs: number;
    frameIndex: number;
    captured: Record<string, unknown>;
    readSlot: (slot: number) => number;
    interpolate: typeof interpolate;
    clamp: typeof clamp;
    Extrapolation: typeof Extrapolation;
  }) => number | number[] | Record<string, number> | void;
  inputSlots: number[];
  outputSlots: number[];
  captured: Record<string, unknown>;
  cancelled: boolean;
}

let sab: SharedArrayBuffer | null = null;
let i32: Int32Array | null = null;
let f64: Float64Array | null = null;
let capacity = 0;

const worklets = new Map<string, RegisteredWorklet>();

function readSlotRaw(slot: number): number {
  if (!f64 || slot < 0 || slot >= capacity) return 0;
  return f64[SLOTS_F64_OFFSET + slot] ?? 0;
}

function writeSlotsSeqlock(updates: Array<{ slot: number; value: number }>): void {
  if (!i32 || !f64 || updates.length === 0) return;
  // Begin write (seqLock becomes odd)
  Atomics.add(i32, HEADER_I32_SEQLOCK, 1);
  try {
    for (const u of updates) {
      if (u.slot >= 0 && u.slot < capacity && Number.isFinite(u.value)) {
        f64[SLOTS_F64_OFFSET + u.slot] = u.value;
      }
    }
    f64[HEADER_F64_TIMESTAMP] = performance.now();
  } finally {
    // End write (seqLock becomes even)
    Atomics.add(i32, HEADER_I32_SEQLOCK, 1);
    Atomics.add(i32, HEADER_I32_WRITE_COUNT, 1);
  }
}

function compileWorkletSource(source: string): RegisteredWorklet['fn'] {
  // Compile user worklet closure string `(ctx) => ...` or function declaration
  const factory = new Function(
    'interpolate',
    'clamp',
    'Extrapolation',
    `"use strict"; return (${source});`
  );
  const compiled = factory(interpolate, clamp, Extrapolation);
  if (typeof compiled !== 'function') {
    throw new TypeError('Worklet source did not evaluate to a function');
  }
  return compiled as RegisteredWorklet['fn'];
}

function executeWorkletEntry(
  w: RegisteredWorklet,
  frameTimeSec: number,
  dtMs: number,
  frameIndex: number
): { ok: boolean; values?: number[]; error?: string } {
  if (w.cancelled) {
    return { ok: true, values: w.outputSlots.map((s) => readSlotRaw(s)) };
  }
  const inputs = w.inputSlots.map((s) => readSlotRaw(s));
  try {
    const out = w.fn({
      inputs,
      frameTimeSec,
      dtMs,
      frameIndex,
      captured: w.captured,
      readSlot: readSlotRaw,
      interpolate,
      clamp,
      Extrapolation,
    });

    const updates: Array<{ slot: number; value: number }> = [];
    if (typeof out === 'number' && Number.isFinite(out) && w.outputSlots.length > 0) {
      updates.push({ slot: w.outputSlots[0]!, value: out });
    } else if (Array.isArray(out)) {
      const n = Math.min(out.length, w.outputSlots.length);
      for (let i = 0; i < n; i++) {
        const v = out[i];
        if (typeof v === 'number' && Number.isFinite(v)) {
          updates.push({ slot: w.outputSlots[i]!, value: v });
        }
      }
    } else if (out && typeof out === 'object') {
      const vals = Object.values(out);
      const n = Math.min(vals.length, w.outputSlots.length);
      for (let i = 0; i < n; i++) {
        const v = vals[i];
        if (typeof v === 'number' && Number.isFinite(v)) {
          updates.push({ slot: w.outputSlots[i]!, value: v });
        }
      }
    }

    if (updates.length > 0) {
      writeSlotsSeqlock(updates);
    }

    return {
      ok: true,
      values: w.outputSlots.map((s) => readSlotRaw(s)),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (i32) {
      Atomics.or(i32, HEADER_I32_FLAGS, FLAG_WORKLET_ERROR);
    }
    workerScope.postMessage({
      type: 'workletError',
      workletId: w.id,
      message,
    });
    return { ok: false, error: message };
  }
}

workerScope.onmessage = (event: MessageEvent) => {
  const msg = event.data as Record<string, unknown> | null;
  if (!msg || typeof msg !== 'object') return;
  const type = String(msg.type ?? '');
  const reqId = typeof msg.reqId === 'number' ? msg.reqId : undefined;

  if (type === 'init') {
    const buf = msg.sab;
    const cap = Number(msg.capacity ?? 0);
    if (!(buf instanceof SharedArrayBuffer) || cap <= 0) {
      workerScope.postMessage({ type: 'result', reqId, ok: false, error: 'Invalid SharedArrayBuffer init' });
      return;
    }
    sab = buf;
    i32 = new Int32Array(sab);
    f64 = new Float64Array(sab);
    capacity = cap;
    if (i32[0] === OP_COMP_SV_MAGIC && i32[1] === OP_COMP_SV_VERSION) {
      Atomics.or(i32, HEADER_I32_FLAGS, FLAG_WORKER_READY);
    }
    workerScope.postMessage({ type: 'ready', reqId, ok: true });
    return;
  }

  if (type === 'register') {
    const id = String(msg.id ?? '');
    const source = String(msg.source ?? '');
    const inputSlots = Array.isArray(msg.inputSlots) ? (msg.inputSlots as number[]) : [];
    const outputSlots = Array.isArray(msg.outputSlots) ? (msg.outputSlots as number[]) : [];
    const captured =
      msg.captured && typeof msg.captured === 'object'
        ? (msg.captured as Record<string, unknown>)
        : {};
    try {
      const fn = compileWorkletSource(source);
      worklets.set(id, {
        id,
        fn,
        inputSlots,
        outputSlots,
        captured,
        cancelled: false,
      });
      workerScope.postMessage({ type: 'result', reqId, ok: true, workletId: id });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (i32) Atomics.or(i32, HEADER_I32_FLAGS, FLAG_WORKLET_ERROR);
      workerScope.postMessage({ type: 'workletError', workletId: id, message });
      workerScope.postMessage({ type: 'result', reqId, ok: false, error: message, workletId: id });
    }
    return;
  }

  if (type === 'step') {
    const id = String(msg.workletId ?? '');
    const w = worklets.get(id);
    if (!w) {
      workerScope.postMessage({ type: 'result', reqId, ok: false, error: `Unknown worklet: ${id}` });
      return;
    }
    const frameTimeSec = Number(msg.frameTimeSec ?? 0);
    const dtMs = Number(msg.dtMs ?? 1000 / 120);
    const frameIndex = Number(msg.frameIndex ?? 0);
    const res = executeWorkletEntry(w, frameTimeSec, dtMs, frameIndex);
    workerScope.postMessage({ type: 'result', reqId, workletId: id, ...res });
    return;
  }

  if (type === 'stepAll') {
    const frameTimeSec = Number(msg.frameTimeSec ?? 0);
    const dtMs = Number(msg.dtMs ?? 1000 / 120);
    const frameIndex = Number(msg.frameIndex ?? 0);
    const errors: Array<{ workletId: string; error: string }> = [];
    for (const w of worklets.values()) {
      if (w.cancelled) continue;
      const res = executeWorkletEntry(w, frameTimeSec, dtMs, frameIndex);
      if (!res.ok && res.error) {
        errors.push({ workletId: w.id, error: res.error });
      }
    }
    workerScope.postMessage({
      type: 'result',
      reqId,
      ok: errors.length === 0,
      errors,
    });
    return;
  }

  if (type === 'cancel') {
    const id = typeof msg.workletId === 'string' ? msg.workletId : null;
    if (id) {
      const w = worklets.get(id);
      if (w) w.cancelled = true;
    } else {
      for (const w of worklets.values()) w.cancelled = true;
    }
    workerScope.postMessage({ type: 'result', reqId, ok: true });
    return;
  }

  if (type === 'ping') {
    workerScope.postMessage({ type: 'result', reqId, ok: true, alive: true });
    return;
  }

  if (type === 'shutdown') {
    worklets.clear();
    workerScope.postMessage({ type: 'result', reqId, ok: true });
    workerScope.close();
  }
};
