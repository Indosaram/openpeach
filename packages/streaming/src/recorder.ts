/**
 * OpenPeach `.oprec` Scene Recorder & Go-Live Resumer
 *
 * Records timestamped CPU-only scene diffs, input events, and network responses
 * into compact JSONL (tens of KB, zero pixels stored). Supports scrubbing to any
 * frame or timestamp and Go-Live Resume: replaying recorded inputs up to the
 * chosen timestamp to hand off a live, interactive application state.
 */

import {
  applySceneDiff,
  cloneSceneNode,
  encodeSceneDiff,
  type InputEvent,
  type SceneDiffPacket,
  type SerializableSceneNode,
} from './protocol.ts';

export interface OprecHeader {
  kind: 'header';
  version: 1;
  appName: string;
  profile: string;
  createdAtIso: string;
}

export interface OprecInputEntry {
  kind: 'input';
  seq: number;
  timestampMs: number;
  frameNumber: number;
  event: InputEvent;
}

export interface OprecCommitEntry {
  kind: 'commit';
  seq: number;
  timestampMs: number;
  frameNumber: number;
  sceneHash: string;
  diff: SceneDiffPacket;
}

export interface OprecNetworkEntry {
  kind: 'network';
  seq: number;
  timestampMs: number;
  url: string;
  method: string;
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export type OprecLine = OprecHeader | OprecInputEntry | OprecCommitEntry | OprecNetworkEntry;

export interface OprecRecording {
  header: OprecHeader;
  inputs: OprecInputEntry[];
  commits: OprecCommitEntry[];
  network: OprecNetworkEntry[];
}

export interface SceneRecorderOptions {
  appName?: string;
  profile?: string;
  keyframeInterval?: number;
  /**
   * Maximum retained commits (default 108000, 30 min at 60fps). When exceeded, the
   * oldest commits are evicted a whole keyframe group at a time, so the oldest
   * retained commit is always a keyframe and every retained commit stays scrubbable.
   */
  maxCommits?: number;
  /**
   * Maximum retained input entries (default 100000, oldest evicted first).
   * Go-Live replays from the first input, so evicting inputs makes it approximate.
   */
  maxInputs?: number;
  /** Maximum retained network entries (default 10000, oldest evicted first). */
  maxNetworkEntries?: number;
}

function jsonlLineBytes(line: OprecLine): number {
  return Buffer.byteLength(JSON.stringify(line), 'utf8') + 1; // + trailing newline
}

export class SceneRecorder {
  private readonly header: OprecHeader;
  private readonly keyframeInterval: number;
  private readonly maxCommits: number;
  private readonly maxInputs: number;
  private readonly maxNetworkEntries: number;
  private seq = 0;
  private commitSeq = 0;
  private prevScene: any = null;
  private inputs: OprecInputEntry[] = [];
  private commits: OprecCommitEntry[] = [];
  private network: OprecNetworkEntry[] = [];
  /** Serialized JSONL size of each retained entry, parallel to the entry arrays. */
  private inputBytes: number[] = [];
  private commitBytes: number[] = [];
  private networkBytes: number[] = [];
  private byteSize: number;
  private evictedCount = 0;

  constructor(options: SceneRecorderOptions = {}) {
    this.keyframeInterval = Math.max(1, options.keyframeInterval ?? 30);
    this.maxCommits = Math.max(1, options.maxCommits ?? 108_000);
    this.maxInputs = Math.max(1, options.maxInputs ?? 100_000);
    this.maxNetworkEntries = Math.max(1, options.maxNetworkEntries ?? 10_000);
    this.header = {
      kind: 'header',
      version: 1,
      appName: options.appName ?? 'openpeach-app',
      profile: options.profile ?? 'iphone-17-pro',
      createdAtIso: new Date().toISOString(),
    };
    this.byteSize = jsonlLineBytes(this.header);
  }

  private evictOldest(entries: OprecLine[], bytes: number[], count: number): void {
    entries.splice(0, count);
    for (let i = 0; i < count; i++) {
      const sz = bytes[i];
      if (sz >= 0) this.byteSize -= sz;
    }
    bytes.splice(0, count);
    this.evictedCount += count;
  }

  private flushUnmeasuredBytes(entries: OprecLine[], bytes: number[]): void {
    for (let i = bytes.length - 1; i >= 0 && bytes[i] < 0; i--) {
      const sz = jsonlLineBytes(entries[i]);
      bytes[i] = sz;
      this.byteSize += sz;
    }
  }

  private evictCommitGroups(): void {
    while (this.commits.length > this.maxCommits) {
      // Drop the oldest keyframe group: everything before the next keyframe.
      let next = 1;
      while (next < this.commits.length && !this.commits[next].diff.isKeyframe) next += 1;
      if (next >= this.commits.length) return; // only one group left; keep it scrubbable
      this.evictOldest(this.commits, this.commitBytes, next);
    }
  }

  recordInput(event: InputEvent, frameNumber: number, timestampMs: number): OprecInputEntry {
    const entry: OprecInputEntry = {
      kind: 'input',
      seq: ++this.seq,
      timestampMs,
      frameNumber,
      event: { ...event },
    };
    this.inputs.push(entry);
    this.inputBytes.push(-1);
    if (this.inputs.length > this.maxInputs) {
      this.evictOldest(this.inputs, this.inputBytes, this.inputs.length - this.maxInputs);
    }
    return entry;
  }

  recordCommit(frame: {
    frameNumber: number;
    displayTimestampMs: number;
    sceneHash: string;
    scene: any;
    accessibilityTree?: unknown;
    springStates?: Map<string, { value: number; velocity: number; settled?: boolean }>;
  }): OprecCommitEntry {
    const commitIdx = this.commitSeq++;
    const forceKeyframe = commitIdx === 0 || commitIdx % this.keyframeInterval === 0;

    const diff = encodeSceneDiff(this.prevScene, frame.scene, {
      seq: commitIdx + 1,
      frameNumber: frame.frameNumber,
      displayTimestampMs: frame.displayTimestampMs,
      sceneHash: frame.sceneHash,
      sentAtMs: frame.displayTimestampMs,
      forceKeyframe,
      accessibilityTree: frame.accessibilityTree,
      springStates: frame.springStates,
    });

    this.prevScene = frame.scene;

    const entry: OprecCommitEntry = {
      kind: 'commit',
      seq: ++this.seq,
      timestampMs: frame.displayTimestampMs,
      frameNumber: frame.frameNumber,
      sceneHash: frame.sceneHash,
      diff,
    };
    this.commits.push(entry);
    this.commitBytes.push(-1);
    this.evictCommitGroups();
    return entry;
  }

  recordNetworkResponse(params: {
    url: string;
    method?: string;
    status: number;
    body: unknown;
    headers?: Record<string, string>;
    timestampMs: number;
  }): OprecNetworkEntry {
    const entry: OprecNetworkEntry = {
      kind: 'network',
      seq: ++this.seq,
      timestampMs: params.timestampMs,
      url: params.url,
      method: params.method ?? 'GET',
      status: params.status,
      body: params.body,
      ...(params.headers ? { headers: { ...params.headers } } : {}),
    };
    this.network.push(entry);
    this.networkBytes.push(-1);
    if (this.network.length > this.maxNetworkEntries) {
      this.evictOldest(
        this.network,
        this.networkBytes,
        this.network.length - this.maxNetworkEntries
      );
    }
    return entry;
  }

  toRecording(): OprecRecording {
    return {
      header: { ...this.header },
      inputs: [...this.inputs],
      commits: [...this.commits],
      network: [...this.network],
    };
  }

  toJSONL(): string {
    // Merge the three seq-ordered streams back into recording order.
    const out: string[] = [JSON.stringify(this.header)];
    let i = 0;
    let c = 0;
    let n = 0;
    const { inputs, commits, network } = this;
    while (i < inputs.length || c < commits.length || n < network.length) {
      const iSeq = i < inputs.length ? inputs[i].seq : Infinity;
      const cSeq = c < commits.length ? commits[c].seq : Infinity;
      const nSeq = n < network.length ? network[n].seq : Infinity;
      if (iSeq <= cSeq && iSeq <= nSeq) out.push(JSON.stringify(inputs[i++]));
      else if (cSeq <= nSeq) out.push(JSON.stringify(commits[c++]));
      else out.push(JSON.stringify(network[n++]));
    }
    return out.join('\n') + '\n';
  }

  getStats(): {
    commitCount: number;
    inputCount: number;
    networkCount: number;
    byteSize: number;
    durationMs: number;
    evictedCount: number;
  } {
    const lastCommit = this.commits[this.commits.length - 1];
    const firstCommit = this.commits[0];
    const durationMs =
      lastCommit && firstCommit ? Math.max(0, lastCommit.timestampMs - firstCommit.timestampMs) : 0;

    this.flushUnmeasuredBytes(this.inputs, this.inputBytes);
    this.flushUnmeasuredBytes(this.commits, this.commitBytes);
    this.flushUnmeasuredBytes(this.network, this.networkBytes);

    return {
      commitCount: this.commits.length,
      inputCount: this.inputs.length,
      networkCount: this.network.length,
      byteSize: this.byteSize,
      durationMs: Math.round(durationMs * 1000) / 1000,
      evictedCount: this.evictedCount,
    };
  }

  static parseJSONL(jsonl: string): OprecRecording {
    let header: OprecHeader | null = null;
    const inputs: OprecInputEntry[] = [];
    const commits: OprecCommitEntry[] = [];
    const network: OprecNetworkEntry[] = [];

    const len = jsonl.length;
    let start = 0;
    while (start < len) {
      let nl = jsonl.indexOf('\n', start);
      if (nl === -1) nl = len;
      let s = start;
      let e = nl;
      if (e > s && jsonl.charCodeAt(e - 1) === 13) e--;
      while (s < e && jsonl.charCodeAt(s) <= 32) s++;
      while (e > s && jsonl.charCodeAt(e - 1) <= 32) e--;
      start = nl + 1;
      if (s === e) continue;

      const parsed = JSON.parse(jsonl.slice(s, e)) as OprecLine;
      if (parsed.kind === 'header') {
        header = parsed;
      } else if (parsed.kind === 'input') {
        inputs.push(parsed);
      } else if (parsed.kind === 'commit') {
        commits.push(parsed);
      } else if (parsed.kind === 'network') {
        network.push(parsed);
      }
    }

    if (!header) {
      throw new Error('Invalid .oprec recording: missing header line');
    }

    return { header, inputs, commits, network };
  }
}

export interface ScrubResult {
  commitIndex: number;
  frameNumber: number;
  timestampMs: number;
  sceneHash: string;
  scene: SerializableSceneNode | null;
  accessibilityTree?: unknown;
}

export interface TimelinePoint {
  commitIndex: number;
  frameNumber: number;
  timestampMs: number;
  sceneHash: string;
  isKeyframe: boolean;
  damageCount: number;
}

export interface GoLiveResult<TApp = any, TLoop = any> {
  app: TApp;
  loop: TLoop;
  replayedInputs: number;
  targetTimestampMs: number;
  targetFrameNumber: number;
  finalFrameNumber: number;
  sceneHash: string;
  networkCache: Map<string, OprecNetworkEntry[]>;
}

export class GoLiveResumer {
  private readonly recording: OprecRecording;
  private lastScrubIndex = -1;
  private lastScrubScene: SerializableSceneNode | null = null;

  constructor(recording: OprecRecording) {
    this.recording = recording;
  }

  static fromJSONL(jsonl: string): GoLiveResumer {
    return new GoLiveResumer(SceneRecorder.parseJSONL(jsonl));
  }

  getRecording(): OprecRecording {
    return this.recording;
  }

  getTimeline(): TimelinePoint[] {
    return this.recording.commits.map((c, idx) => ({
      commitIndex: idx,
      frameNumber: c.frameNumber,
      timestampMs: c.timestampMs,
      sceneHash: c.sceneHash,
      isKeyframe: c.diff.isKeyframe,
      damageCount: c.diff.damageRects.length,
    }));
  }

  /**
   * Reconstructs the scene at the given commit index. Advances incrementally
   * from the cached scrub cursor when scrubbing forward within the same
   * keyframe group, otherwise walks forward from the nearest preceding
   * keyframe. Returns an isolated clone so caller mutations cannot corrupt
   * the cached cursor.
   */
  scrubToIndex(commitIndex: number): ScrubResult {
    const commits = this.recording.commits;
    if (commits.length === 0) {
      return {
        commitIndex: -1,
        frameNumber: 0,
        timestampMs: 0,
        sceneHash: '',
        scene: null,
      };
    }

    const clampedIdx = Math.max(0, Math.min(commits.length - 1, commitIndex));

    let scene: SerializableSceneNode | null;
    if (this.lastScrubIndex === clampedIdx) {
      scene = this.lastScrubScene;
    } else {
      let canAdvanceFromCache = false;
      let startIdx = clampedIdx;

      if (this.lastScrubIndex >= 0 && clampedIdx > this.lastScrubIndex) {
        // Check only commits in (lastScrubIndex, clampedIdx] for an intervening keyframe.
        while (startIdx > this.lastScrubIndex && !commits[startIdx].diff.isKeyframe) {
          startIdx -= 1;
        }
        if (startIdx === this.lastScrubIndex) {
          canAdvanceFromCache = true;
        }
      } else {
        // Initial or backward scrub: locate nearest preceding keyframe.
        while (startIdx > 0 && !commits[startIdx].diff.isKeyframe) {
          startIdx -= 1;
        }
      }

      if (canAdvanceFromCache) {
        scene = this.lastScrubScene;
        for (let i = this.lastScrubIndex + 1; i <= clampedIdx; i++) {
          scene = applySceneDiff(scene, commits[i].diff);
        }
      } else {
        scene = null;
        for (let i = startIdx; i <= clampedIdx; i++) {
          scene = applySceneDiff(scene, commits[i].diff);
        }
      }

      this.lastScrubIndex = clampedIdx;
      this.lastScrubScene = scene;
    }

    const target = commits[clampedIdx];
    return {
      commitIndex: clampedIdx,
      frameNumber: target.frameNumber,
      timestampMs: target.timestampMs,
      sceneHash: target.sceneHash,
      scene: scene ? cloneSceneNode(scene) : null,
      accessibilityTree: target.diff.accessibilityTree,
    };
  }

  scrubToTimestamp(timestampMs: number): ScrubResult {
    const commits = this.recording.commits;
    if (commits.length === 0) return this.scrubToIndex(-1);

    let chosen = 0;
    for (let i = 0; i < commits.length; i++) {
      if (commits[i].timestampMs <= timestampMs) {
        chosen = i;
      } else {
        break;
      }
    }
    return this.scrubToIndex(chosen);
  }

  scrubToFrame(frameNumber: number): ScrubResult {
    const commits = this.recording.commits;
    if (commits.length === 0) return this.scrubToIndex(-1);

    let chosen = 0;
    for (let i = 0; i < commits.length; i++) {
      if (commits[i].frameNumber <= frameNumber) {
        chosen = i;
      } else {
        break;
      }
    }
    return this.scrubToIndex(chosen);
  }

  getNetworkResponsesUpTo(timestampMs: number): OprecNetworkEntry[] {
    return this.recording.network.filter((n) => n.timestampMs <= timestampMs);
  }

  /**
   * Go-Live Resume:
   * Instantiates a fresh app + FrameLoop and deterministically replays all
   * recorded inputs and frame ticks up to the requested timestamp/frame,
   * handing back a live interactive session at that exact state.
   */
  goLiveAt<TApp = any, TLoop = any>(options: {
    timestampMs?: number;
    frameNumber?: number;
    createSession: () => { app: TApp; loop: TLoop };
  }): GoLiveResult<TApp, TLoop> {
    const commits = this.recording.commits;
    const lastCommit = commits[commits.length - 1];

    let targetCommit: OprecCommitEntry | undefined;
    if (options.frameNumber !== undefined) {
      for (let i = commits.length - 1; i >= 0; i--) {
        if (commits[i].frameNumber <= options.frameNumber) {
          targetCommit = commits[i];
          break;
        }
      }
      if (!targetCommit) targetCommit = commits[0];
    } else if (options.timestampMs !== undefined) {
      for (let i = commits.length - 1; i >= 0; i--) {
        if (commits[i].timestampMs <= options.timestampMs) {
          targetCommit = commits[i];
          break;
        }
      }
      if (!targetCommit) targetCommit = commits[0];
    } else {
      targetCommit = lastCommit;
    }

    const targetFrameNumber = targetCommit?.frameNumber ?? 1;
    const targetTimestampMs = targetCommit?.timestampMs ?? 0;

    const { app, loop } = options.createSession();
    const anyLoop = loop as any;

    // Recorded display timestamp of every committed frame. Replay steps each frame by
    // the recorded per-frame dt (not a fixed 1/fps), so variable-frame-time sessions
    // replay springs, momentum and gesture timing exactly.
    const frameTimestamps = new Map<number, number>();
    const sortedFrames: number[] = [];
    let isSorted = true;
    let prevFrame = -Infinity;
    for (let i = 0; i < commits.length; i++) {
      const c = commits[i];
      if (!frameTimestamps.has(c.frameNumber)) {
        if (c.frameNumber < prevFrame) isSorted = false;
        prevFrame = c.frameNumber;
        sortedFrames.push(c.frameNumber);
      }
      frameTimestamps.set(c.frameNumber, c.timestampMs);
    }
    if (!isSorted) sortedFrames.sort((a, b) => a - b);
    const timestampForFrame = (frame: number): number | undefined => {
      const exact = frameTimestamps.get(frame);
      if (exact !== undefined) return exact;
      // Uncommitted frame: interpolate between the surrounding commits.
      let lo = 0;
      let hi = sortedFrames.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sortedFrames[mid] < frame) lo = mid + 1;
        else hi = mid;
      }
      const after = sortedFrames[lo];
      const before = sortedFrames[lo - 1];
      if (after === undefined || before === undefined) return undefined;
      const t0 = frameTimestamps.get(before)!;
      const t1 = frameTimestamps.get(after)!;
      return Math.round((t0 + ((t1 - t0) * (frame - before)) / (after - before)) * 1000) / 1000;
    };

    // Group recorded inputs that occurred at or before targetFrameNumber
    const eligibleInputs = this.recording.inputs
      .filter((inp) => inp.frameNumber <= targetFrameNumber && inp.timestampMs <= targetTimestampMs)
      .sort((a, b) => a.frameNumber - b.frameNumber || a.seq - b.seq);
    // Inputs keep their exact original timestamps so gesture recognizers see the
    // recorded timing: the event's own timestamp when it carried one, else the display
    // time at enqueue (the previous frame's timestamp, which FrameLoop.enqueueInput
    // defaulted to live), else the recorded frame timestamp.
    const replayInput = (inp: OprecInputEntry) => {
      anyLoop.enqueueInput({
        ...inp.event,
        timestampMs:
          inp.event.timestampMs ?? timestampForFrame(inp.frameNumber - 1) ?? inp.timestampMs,
      });
    };

    const inputsByFrame = new Map<number, OprecInputEntry[]>();
    for (const inp of eligibleInputs) {
      const list = inputsByFrame.get(inp.frameNumber) ?? [];
      list.push(inp);
      inputsByFrame.set(inp.frameNumber, list);
    }

    // FrameLoop starts at frameNumber = 1 (initial mount commit).
    // Step frame-by-frame up to targetFrameNumber, injecting recorded inputs on their exact frames.
    let replayedInputs = 0;
    const currentFrame = anyLoop.frameNumber ?? 1;

    // Handle any inputs recorded on frame 1 (if any)
    if (inputsByFrame.has(currentFrame)) {
      for (const inp of inputsByFrame.get(currentFrame)!) {
        replayInput(inp);
        replayedInputs += 1;
      }
    }

    while ((anyLoop.frameNumber ?? 0) < targetFrameNumber) {
      const nextFrameNumber = (anyLoop.frameNumber ?? 0) + 1;
      const frameInputs = inputsByFrame.get(nextFrameNumber);
      if (frameInputs) {
        for (const inp of frameInputs) {
          replayInput(inp);
          replayedInputs += 1;
        }
      }
      const frameTimestampMs = timestampForFrame(nextFrameNumber);
      if (frameTimestampMs === undefined) {
        anyLoop.step();
      } else {
        anyLoop.step(Math.max(0, frameTimestampMs - (anyLoop.displayTimestampMs ?? 0)));
      }
    }

    const networkCache = new Map<string, OprecNetworkEntry[]>();
    for (const net of this.getNetworkResponsesUpTo(targetTimestampMs)) {
      const existing = networkCache.get(net.url) ?? [];
      existing.push(net);
      networkCache.set(net.url, existing);
    }

    return {
      app,
      loop,
      replayedInputs,
      targetTimestampMs,
      targetFrameNumber,
      finalFrameNumber: anyLoop.frameNumber,
      sceneHash: anyLoop.computeSceneHash(),
      networkCache,
    };
  }
}
