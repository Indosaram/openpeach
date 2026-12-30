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
  private readonly ring: Float64Array;
  private readonly sorted: Float64Array;
  private ringHead = 0;
  private sampleCount = 0;
  private queue: BufferedEntry<T>[] = [];
  private bypassedCount = 0;

  constructor(options: PlayoutBufferOptions = {}) {
    this.windowSize = Math.max(1, options.windowSize ?? 60);
    this.maxBufferMs = Math.max(0, options.maxBufferMs ?? 50);
    this.ring = new Float64Array(this.windowSize);
    this.sorted = new Float64Array(this.windowSize);
  }

  /**
   * Records a transit time observation in milliseconds in O(W) without allocations.
   */
  recordTransit(transitMs: number): void {
    const clamped = Math.max(0, Number.isFinite(transitMs) ? transitMs : 0);
    const sorted = this.sorted;
    let count = this.sampleCount;

    if (count === this.windowSize) {
      const evicted = this.ring[this.ringHead];
      this.ring[this.ringHead] = clamped;
      this.ringHead = this.ringHead + 1 === this.windowSize ? 0 : this.ringHead + 1;
      if (evicted === clamped) return;

      // Binary-search evicted sample in sorted[0..count-1] and remove it
      let lo = 0;
      let hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid] < evicted) lo = mid + 1;
        else hi = mid;
      }
      if (lo + 1 < count) sorted.copyWithin(lo, lo + 1, count);
      count -= 1;
    } else {
      this.ring[count] = clamped;
      this.sampleCount = count + 1;
    }

    // Binary-search insertion position in sorted[0..count]
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid] < clamped) lo = mid + 1;
      else hi = mid;
    }
    if (lo < count) sorted.copyWithin(lo + 1, lo, count);
    sorted[lo] = clamped;
  }

  /**
   * Computes `minTransit + min(p95Jitter, maxBufferMs)` in O(1) with zero allocations.
   */
  computeMetrics(): { minTransitMs: number; p95JitterMs: number; targetDelayMs: number } {
    const len = this.sampleCount;
    if (len === 0) {
      return { minTransitMs: 0, p95JitterMs: 0, targetDelayMs: 0 };
    }

    const minTransitMs = this.sorted[0];
    const p95Index = Math.max(0, Math.min(len - 1, Math.ceil(0.95 * len) - 1));
    const p95JitterMs = this.sorted[p95Index] - minTransitMs;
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
      this.bypassedCount += 1;
      const queue = this.queue;
      const qLen = queue.length;
      if (qLen === 0) {
        return {
          immediate: packet,
          flushed: [],
          playoutAtMs: receivedAtMs,
          delayMs: 0,
          bypassed: true,
        };
      }
      // Queue is seq-sorted: find split index where entry.packet.seq > packet.seq.
      let split = qLen;
      if (queue[qLen - 1].packet.seq > packet.seq) {
        split = 0;
        while (split < qLen && queue[split].packet.seq <= packet.seq) split += 1;
      }
      const flushed = new Array<T>(split);
      for (let i = 0; i < split; i++) flushed[i] = queue[i].packet;
      if (split === qLen) {
        queue.length = 0;
      } else if (split > 0) {
        queue.splice(0, split);
      }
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
   * Inserts by seq (O(1) fast path for in-order packets, binary search otherwise) and
   * keeps playout times non-decreasing along the queue.
   */
  private insertOrdered(packet: T, playoutAtMs: number): number {
    const queue = this.queue;
    const qLen = queue.length;
    if (qLen === 0) {
      queue.push({ packet, playoutAtMs });
      return playoutAtMs;
    }
    const last = queue[qLen - 1];
    if (last.packet.seq <= packet.seq) {
      const scheduledAtMs = playoutAtMs >= last.playoutAtMs ? playoutAtMs : last.playoutAtMs;
      queue.push({ packet, playoutAtMs: scheduledAtMs });
      return scheduledAtMs;
    }
    let lo = 0;
    let hi = qLen;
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
    const queue = this.queue;
    const qLen = queue.length;
    if (qLen === 0 || queue[0].playoutAtMs > nowMs) return [];
    let count = 1;
    while (count < qLen && queue[count].playoutAtMs <= nowMs) {
      count += 1;
    }
    const out = new Array<T>(count);
    for (let i = 0; i < count; i++) out[i] = queue[i].packet;
    if (count === qLen) {
      queue.length = 0;
    } else {
      queue.splice(0, count);
    }
    return out;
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
      sampleCount: this.sampleCount,
      minTransitMs,
      p95JitterMs,
      targetDelayMs,
      bufferedCount: this.queue.length,
      bypassedCount: this.bypassedCount,
    };
  }

  reset(): void {
    this.ringHead = 0;
    this.sampleCount = 0;
    this.queue.length = 0;
    this.bypassedCount = 0;
  }
}
