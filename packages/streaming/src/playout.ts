/**
 * OpenPeach Adaptive Playout Buffer (Peach Section 10)
 *
 * Tracks recent network transit times and computes the playout target
 * `minTransit + min(p95Jitter, maxBufferMs)`: only the jitter component is
 * capped, so slow-but-steady links still get smoothed. Commits during active
 * motion are scheduled at `sentAtMs + target` (the arrival-normalized delay
 * applied is `target - transit`), and idle commits bypass buffering for
 * zero-latency tap feedback after flushing any queued motion diffs in order.
 */

export interface PlayoutPacket {
  seq: number;
  sentAtMs: number;
  inMotion: boolean;
}

export interface PlayoutBufferOptions {
  /** Number of recent transit samples to keep in the sliding window (default 60). */
  windowSize?: number;
  /** Maximum jitter buffering added on top of minTransit, in milliseconds (default 50ms per Peach Section 10). */
  maxBufferMs?: number;
}

export interface PlayoutEnqueueResult<T extends PlayoutPacket> {
  /** Non-null when packet should be presented immediately (idle bypass or already due). */
  immediate: T | null;
  /**
   * Previously queued packets released early by an idle bypass, in sequence order.
   * They are incremental diffs and must be presented before `immediate`.
   */
  flushed: T[];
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
   * Computes `minTransit + min(p95Jitter, maxBufferMs)`.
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
    const targetDelayMs = minTransitMs + Math.min(this.maxBufferMs, p95JitterMs);

    return {
      minTransitMs: Math.round(minTransitMs * 1000) / 1000,
      p95JitterMs: Math.round(p95JitterMs * 1000) / 1000,
      targetDelayMs: Math.round(targetDelayMs * 1000) / 1000,
    };
  }

  /**
   * Pushes an arriving scene commit into the playout buffer.
   * - When idle (`!packet.inMotion`), bypasses playout delay for zero-latency tap feedback,
   *   releasing queued motion diffs in `flushed` (they must be applied before `immediate`).
   * - During active motion (`packet.inMotion`), buffers until `sentAtMs + targetDelayMs`,
   *   never earlier than a lower-seq packet so incremental diffs play out in order.
   */
  push(packet: T, receivedAtMs: number): PlayoutEnqueueResult<T> {
    const transitMs = Math.max(0, receivedAtMs - packet.sentAtMs);
    this.recordTransit(transitMs);

    if (!packet.inMotion) {
      // Idle bypass: zero-latency presentation. Release only queued motion diffs
      // with seq <= packet.seq ahead of this packet so higher-seq packets never
      // play before an out-of-order lower-seq idle packet.
      const flushed: T[] = [];
      const remaining: typeof this.queue = [];
      for (const entry of this.queue) {
        if (entry.packet.seq <= packet.seq) {
          flushed.push(entry.packet);
        } else {
          remaining.push(entry);
        }
      }
      this.queue = remaining;
      this.bypassedCount += 1;
      return {
        immediate: packet,
        flushed,
        playoutAtMs: receivedAtMs,
        delayMs: 0,
        bypassed: true,
      };
    }

    const { targetDelayMs } = this.computeMetrics();
    const idealPlayoutAtMs = packet.sentAtMs + targetDelayMs;
    const playoutAtMs = Math.max(receivedAtMs, idealPlayoutAtMs);
    if (playoutAtMs - receivedAtMs <= 0.001 && this.queue.length === 0) {
      return {
        immediate: packet,
        flushed: [],
        playoutAtMs: receivedAtMs,
        delayMs: 0,
        bypassed: false,
      };
    }

    const scheduledAtMs = this.insertOrdered(packet, playoutAtMs);

    return {
      immediate: null,
      flushed: [],
      playoutAtMs: scheduledAtMs,
      delayMs: Math.round(Math.max(0, scheduledAtMs - receivedAtMs) * 1000) / 1000,
      bypassed: false,
    };
  }

  /**
   * Inserts by seq (binary search) and keeps playout times non-decreasing along the
   * queue, so the queue is ordered by both seq and playout time. Returns the
   * packet's effective playout time.
   */
  private insertOrdered(packet: T, playoutAtMs: number): number {
    const queue = this.queue;
    let lo = 0;
    let hi = queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (queue[mid].packet.seq <= packet.seq) lo = mid + 1;
      else hi = mid;
    }
    const scheduledAtMs = lo > 0 ? Math.max(playoutAtMs, queue[lo - 1].playoutAtMs) : playoutAtMs;
    queue.splice(lo, 0, { packet, playoutAtMs: scheduledAtMs });
    for (let i = lo + 1; i < queue.length && queue[i].playoutAtMs < scheduledAtMs; i++) {
      queue[i].playoutAtMs = scheduledAtMs;
    }
    return scheduledAtMs;
  }

  /**
   * Drains all buffered packets whose scheduled playout time is <= nowMs.
   */
  drainReady(nowMs: number): T[] {
    let count = 0;
    while (count < this.queue.length && this.queue[count].playoutAtMs <= nowMs) {
      count += 1;
    }
    return count === 0 ? [] : this.queue.splice(0, count).map((entry) => entry.packet);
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
