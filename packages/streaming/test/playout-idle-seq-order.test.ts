import { describe, expect, test } from 'bun:test';
import { PlayoutBuffer, type PlayoutPacket } from '../src/playout.ts';

interface TestPacket extends PlayoutPacket {
  readonly label: string;
}

describe('PlayoutBuffer idle bypass seq-ordering invariants', () => {
  test('out-of-order idle packet must not flush higher-seq queued motion packets ahead of itself', () => {
    const buffer = new PlayoutBuffer<TestPacket>({ maxBufferMs: 120, windowSize: 16 });

    // Seed jitter so motion packets are buffered (transit 0ms then 60ms -> targetDelay 60ms)
    buffer.push({ seq: 1, sentAtMs: 0, inMotion: false, label: 'idle-1' }, 0);
    buffer.push({ seq: 2, sentAtMs: 10, inMotion: false, label: 'idle-2' }, 70);

    // Higher-seq motion packet arrives first and is buffered
    const motionRes = buffer.push({ seq: 5, sentAtMs: 100, inMotion: true, label: 'motion-5' }, 110);
    expect(motionRes.immediate).toBeNull();
    expect(buffer.getStats().bufferedCount).toBe(1);

    // Lower-seq idle packet arrives out of order
    const idleRes = buffer.push({ seq: 4, sentAtMs: 95, inMotion: false, label: 'idle-4' }, 115);
    expect(idleRes.immediate?.seq).toBe(4);
    expect(idleRes.flushed.map((p) => p.seq)).toEqual([]);
    expect(buffer.getStats().bufferedCount).toBe(1);

    // Draining later delivers seq=5 strictly after seq=4
    const drained = buffer.drainReady(1000);
    expect(drained.map((p) => p.seq)).toEqual([5]);
  });
});
