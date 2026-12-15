/**
 * OpenPeach Adaptive Playout Buffer (Peach Section 10)
 *
 * Tracks recent network transit times, computes `minTransit + p95Jitter`
 * capped at 50ms, buffers commits during active motion for smooth pacing,
 * and bypasses buffering when idle for zero-latency tap feedback.
 */

export interface PlayoutPacket {
  seq: number;
  sentAtMs: number;
  inMotion: boolean;
}

export interface PlayoutBufferOptions {
  /** Number of recent transit samples to keep in the sliding window (default 60). */
  windowSize?: number;
  /** Maximum playout target delay in milliseconds (default 50ms per Peach Section 10). */
  maxBufferMs?: number;
}

export interface PlayoutEnqueueResult<T extends PlayoutPacket> {
  /** Non-null when packet should be presented immediately (idle bypass or already due). */
  immediate: T | null;
  /** Scheduled presentation timestamp in ms. */
  playoutAtMs: number;
  /** Applied buffering delay in ms (0 when bypassed). */
  delayMs: number;
  /** True when idle zero-latency bypass was taken. */
  bypassed: boolean;
}

export interface PlayoutStats {
  sampleCount: number;
  minTransitMs: number;
  p95JitterMs: number;
  targetDelayMs: number;
  bufferedCount: number;
  bypassedCount: number;
}

interface BufferedEntry<T extends PlayoutPacket> {
  packet: T;
  playoutAtMs: number;
}

export class PlayoutBuffer<T extends PlayoutPacket = PlayoutPacket> {
  private readonly windowSize: number;
  private readonly maxBufferMs: number;
  private transitSamples: number[] = [];
  private queue: BufferedEntry<T>[] = [];
  private bypassedCount = 0;

  constructor(options: PlayoutBufferOptions = {}) {
    this.windowSize = Math.max(1, options.windowSize ?? 60);
    this.maxBufferMs = Math.max(0, options.maxBufferMs ?? 50);
  }

  /**
   * Records a transit time observation in milliseconds.
   */
  recordTransit(transitMs: number): void {
    const clamped = Math.max(0, Number.isFinite(transitMs) ? transitMs : 0);
    this.transitSamples.push(clamped);
    if (this.transitSamples.length > this.windowSize) {
      this.transitSamples.shift();
    }
  }

  /**
   * Computes `min(minTransit + p95Jitter, maxBufferMs)`.
   */
  computeMetrics(): { minTransitMs: number; p95JitterMs: number; targetDelayMs: number } {
    if (this.transitSamples.length === 0) {
      return { minTransitMs: 0, p95JitterMs: 0, targetDelayMs: 0 };
    }

    let minTransitMs = Infinity;
    for (const sample of this.transitSamples) {
      if (sample < minTransitMs) minTransitMs = sample;
    }

    const jitters = this.transitSamples.map((s) => s - minTransitMs).sort((a, b) => a - b);
    const p95Index = Math.min(jitters.length - 1, Math.ceil(0.95 * jitters.length) - 1);
    const p95JitterMs = jitters[Math.max(0, p95Index)];
    const targetDelayMs = Math.min(this.maxBufferMs, minTransitMs + p95JitterMs);

    return {
      minTransitMs: Math.round(minTransitMs * 1000) / 1000,
      p95JitterMs: Math.round(p95JitterMs * 1000) / 1000,
      targetDelayMs: Math.round(targetDelayMs * 1000) / 1000,
    };
  }

  /**
   * Pushes an arriving scene commit into the playout buffer.
   * - When idle (`!packet.inMotion`), bypasses playout delay for zero-latency tap feedback.
   * - During active motion (`packet.inMotion`), buffers until `sentAtMs + targetDelayMs`.
   */
  push(packet: T, receivedAtMs: number): PlayoutEnqueueResult<T> {
    const transitMs = Math.max(0, receivedAtMs - packet.sentAtMs);
    this.recordTransit(transitMs);

    if (!packet.inMotion) {
      // Idle bypass: zero-latency presentation, drop stale queued motion frames
      this.queue = [];
      this.bypassedCount += 1;
      return {
        immediate: packet,
        playoutAtMs: receivedAtMs,
        delayMs: 0,
        bypassed: true,
      };
    }

    const { targetDelayMs } = this.computeMetrics();
    const idealPlayoutAtMs = packet.sentAtMs + targetDelayMs;
    const playoutAtMs = Math.max(receivedAtMs, idealPlayoutAtMs);
    const delayMs = Math.round(Math.max(0, playoutAtMs - receivedAtMs) * 1000) / 1000;

    if (delayMs <= 0.001 && this.queue.length === 0) {
      return {
        immediate: packet,
        playoutAtMs: receivedAtMs,
        delayMs: 0,
        bypassed: false,
      };
    }

    this.queue.push({ packet, playoutAtMs });
    this.queue.sort((a, b) => a.playoutAtMs - b.playoutAtMs || a.packet.seq - b.packet.seq);

    return {
      immediate: null,
      playoutAtMs,
      delayMs,
      bypassed: false,
    };
  }

  /**
   * Drains all buffered packets whose scheduled playout time is <= nowMs.
   */
  drainReady(nowMs: number): T[] {
    const ready: T[] = [];
    while (this.queue.length > 0 && this.queue[0].playoutAtMs <= nowMs) {
      ready.push(this.queue.shift()!.packet);
    }
    return ready;
  }

  /**
   * Peeks at the next scheduled playout timestamp, or null if queue is empty.
   */
  nextPlayoutAtMs(): number | null {
    return this.queue.length > 0 ? this.queue[0].playoutAtMs : null;
  }

  getStats(): PlayoutStats {
    const { minTransitMs, p95JitterMs, targetDelayMs } = this.computeMetrics();
    return {
      sampleCount: this.transitSamples.length,
      minTransitMs,
      p95JitterMs,
      targetDelayMs,
      bufferedCount: this.queue.length,
      bypassedCount: this.bypassedCount,
    };
  }

  reset(): void {
    this.transitSamples = [];
    this.queue = [];
    this.bypassedCount = 0;
  }
}
