import { afterEach, describe, expect, test } from 'bun:test';
import {
  createMulberry32,
  installDeterministicRuntime,
  withDeterministicRuntime,
  type DeterministicRuntimeHandle,
} from '../src/deterministic-runtime.ts';

const activeHandles: DeterministicRuntimeHandle[] = [];

afterEach(() => {
  while (activeHandles.length > 0) {
    activeHandles.pop()!.restore();
  }
});

describe('Deterministic Runtime Sandbox (deterministic-runtime.ts)', () => {
  test('createMulberry32 generates identical sequences for the same seed and diverges for different seeds', () => {
    const a = createMulberry32(1337);
    const b = createMulberry32(1337);
    const c = createMulberry32(4242);

    const seqA = Array.from({ length: 12 }, () => a.next());
    const seqB = Array.from({ length: 12 }, () => b.next());
    const seqC = Array.from({ length: 12 }, () => c.next());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  test('freezes Date, advances via advanceClockMs, preserves instanceof Date, and restores cleanly', () => {
    const origDate = globalThis.Date;
    const handle = installDeterministicRuntime({
      freezeTimeIso: '2026-06-15T09:41:00.000Z',
    });
    activeHandles.push(handle);

    const expectedEpoch = origDate.parse('2026-06-15T09:41:00.000Z');
    expect(Date.now()).toBe(expectedEpoch);
    expect(handle.now()).toBe(expectedEpoch);

    const d = new Date();
    expect(d instanceof Date).toBe(true);
    expect(d instanceof origDate).toBe(true);
    expect(d.toISOString()).toBe('2026-06-15T09:41:00.000Z');
    expect(typeof Date()).toBe('string');

    // Explicit date constructor arguments still work normally
    const explicit = new Date('2025-01-01T00:00:00.000Z');
    expect(explicit.toISOString()).toBe('2025-01-01T00:00:00.000Z');

    // Advance clock deterministically
    const afterMs = handle.advanceClockMs(60_500);
    expect(afterMs).toBe(expectedEpoch + 60_500);
    expect(Date.now()).toBe(expectedEpoch + 60_500);
    expect(new Date().toISOString()).toBe('2026-06-15T09:42:00.500Z');

    // Restore idempotently
    handle.restore();
    handle.restore();
    expect(globalThis.Date).toBe(origDate);
    expect(Date.now()).not.toBe(expectedEpoch + 60_500);
  });

  test('seeds Math.random() and crypto.getRandomValues() deterministically and restores both', () => {
    const origRandom = Math.random;

    const runOnce = () => {
      const h = installDeterministicRuntime({ seed: 202601 });
      try {
        const nums = [Math.random(), Math.random(), Math.random()];
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        const u32 = new Uint32Array(4);
        crypto.getRandomValues(u32);
        return { nums, bytes: Array.from(bytes), u32: Array.from(u32) };
      } finally {
        h.restore();
      }
    };

    const run1 = runOnce();
    const run2 = runOnce();
    expect(run1).toEqual(run2);
    expect(Math.random).toBe(origRandom);
  });

  test('virtualTimers runs setTimeout, setInterval, and requestAnimationFrame in chronological order', () => {
    const origSetTimeout = globalThis.setTimeout;
    const handle = installDeterministicRuntime({
      freezeTimeIso: '2026-01-01T00:00:00.000Z',
      virtualTimers: true,
      rafIntervalMs: 16,
    });
    activeHandles.push(handle);

    const log: string[] = [];
    const base = Date.now();

    const cancelledId = setTimeout(() => log.push('never'), 10);
    clearTimeout(cancelledId);

    setTimeout(() => log.push(`t50@${Date.now() - base}`), 50);
    setTimeout(() => log.push(`t20@${Date.now() - base}`), 20);
    const intId = setInterval(() => log.push(`int@${Date.now() - base}`), 30);

    const rafFn = (globalThis as unknown as { requestAnimationFrame: (cb: (ts: number) => void) => number })
      .requestAnimationFrame;
    rafFn((ts) => log.push(`raf@${ts - base}`));

    expect(handle.pendingTimerCount()).toBe(4);

    handle.advanceClockMs(65);
    clearInterval(intId);

    expect(log).toEqual([
      'raf@16',
      't20@20',
      'int@30',
      't50@50',
      'int@60',
    ]);
    expect(handle.pendingTimerCount()).toBe(0);

    // flushTimers executes pending finite timeouts
    setTimeout(() => log.push('flushed'), 100);
    const count = handle.flushTimers();
    expect(count).toBe(1);
    expect(log[log.length - 1]).toBe('flushed');

    handle.restore();
    expect(globalThis.setTimeout).toBe(origSetTimeout);
  });

  test('propagates default locale and timeZone to Intl formatters and restores on error', async () => {
    const origDtf = Intl.DateTimeFormat;
    const origNf = Intl.NumberFormat;
    const origTz = process.env.TZ;

    let caught: Error | null = null;
    try {
      await withDeterministicRuntime(
        {
          freezeTimeIso: '2026-07-04T12:00:00.000Z',
          locale: 'de-DE',
          timeZone: 'UTC',
        },
        () => {
          const dtf = new Intl.DateTimeFormat();
          const resolved = dtf.resolvedOptions();
          expect(resolved.locale.toLowerCase()).toContain('de');
          expect(resolved.timeZone).toBe('UTC');

          const nf = new Intl.NumberFormat();
          expect(nf.resolvedOptions().locale.toLowerCase()).toContain('de');
          expect(nf.format(1234.5)).toBe('1.234,5');

          throw new Error('boom');
        }
      );
    } catch (err) {
      caught = err as Error;
    }

    expect(caught?.message).toBe('boom');
    expect(Intl.DateTimeFormat).toBe(origDtf);
    expect(Intl.NumberFormat).toBe(origNf);
    expect(process.env.TZ).toBe(origTz);
  });

  test('forwards unknown timer IDs to host clearTimeout/clearInterval when virtualTimers is active', async () => {
    let hostFired = false;
    const hostTimerId = setTimeout(() => {
      hostFired = true;
    }, 30);

    const handle = installDeterministicRuntime({
      freezeTimeIso: '2026-01-01T00:00:00.000Z',
      virtualTimers: true,
    });
    activeHandles.push(handle);

    // Schedule a virtual timer first so virtual ID 1 exists, then clear the pre-existing host timer
    let virtualFired = false;
    setTimeout(() => {
      virtualFired = true;
    }, 10);
    clearTimeout(hostTimerId);

    handle.advanceClockMs(20);
    expect(virtualFired).toBe(true);

    handle.restore();

    // Give host event loop > 45ms to confirm the cleared host timer never fires
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(hostFired).toBe(false);
  });

  test('M4 & m6 (Audit 2): clearing a fired virtual timer never cancels pre-existing real host timer, guards TZ restore, and forwards unknown cancelAnimationFrame IDs', async () => {
    // 1. M4: Disjoint virtual timer IDs prevent already-fired virtual clearTimeout from cancelling real host timer
    let hostFired = false;
    const hostId = setTimeout(() => {
      hostFired = true;
    }, 35);

    const handle = installDeterministicRuntime({
      freezeTimeIso: '2026-01-01T00:00:00.000Z',
      virtualTimers: true,
    });
    activeHandles.push(handle);

    let virtualFired = false;
    const virtualId = setTimeout(() => {
      virtualFired = true;
    }, 10);
    expect(Number(virtualId)).toBeGreaterThanOrEqual(0x4000_0000);

    // Fire virtual timer first, then call clearTimeout(virtualId) after it already fired
    handle.advanceClockMs(20);
    expect(virtualFired).toBe(true);
    clearTimeout(virtualId);

    handle.restore();
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(hostFired).toBe(true);
    clearTimeout(hostId);

    // 2. m6a: TZ restore guard does not clobber a newer process.env.TZ override
    const origTz = process.env.TZ;
    const hadOrigTz = Object.prototype.hasOwnProperty.call(process.env, 'TZ');
    const tzHandle = installDeterministicRuntime({ timeZone: 'UTC' });
    try {
      expect(process.env.TZ).toBe('UTC');
      process.env.TZ = 'Asia/Seoul';
      tzHandle.restore();
      expect(process.env.TZ).toBe('Asia/Seoul');
    } finally {
      if (hadOrigTz && origTz !== undefined) process.env.TZ = origTz;
      else delete process.env.TZ;
    }

    // 3. m6b: virtualCancelRaf forwards unknown host rAF IDs to original cancelAnimationFrame
    const g = globalThis as Record<string, unknown>;
    const hadCancel = Object.prototype.hasOwnProperty.call(globalThis, 'cancelAnimationFrame');
    const prevCancel = g.cancelAnimationFrame;
    const forwardedIds: number[] = [];
    g.cancelAnimationFrame = (id: number) => {
      forwardedIds.push(id);
    };
    try {
      const rafHandle = installDeterministicRuntime({ virtualTimers: true });
      try {
        const vRaf = (g.requestAnimationFrame as (cb: (t: number) => void) => number)(() => {});
        (g.cancelAnimationFrame as (id: number) => void)(vRaf);
        (g.cancelAnimationFrame as (id: number) => void)(vRaf); // second cancel of virtual ID must NOT forward!
        (g.cancelAnimationFrame as (id: number) => void)(77); // pre-existing host rAF ID MUST forward!
        expect(forwardedIds).toEqual([77]);
      } finally {
        rafHandle.restore();
      }
    } finally {
      if (hadCancel) g.cancelAnimationFrame = prevCancel;
      else delete g.cancelAnimationFrame;
    }
  });
});
