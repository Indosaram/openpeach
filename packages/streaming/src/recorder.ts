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
}

export class SceneRecorder {
  private readonly header: OprecHeader;
  private readonly keyframeInterval: number;
  private seq = 0;
  private commitSeq = 0;
  private prevScene: any = null;
  private lines: OprecLine[] = [];
  private inputs: OprecInputEntry[] = [];
  private commits: OprecCommitEntry[] = [];
  private network: OprecNetworkEntry[] = [];

  constructor(options: SceneRecorderOptions = {}) {
    this.keyframeInterval = Math.max(1, options.keyframeInterval ?? 30);
    this.header = {
      kind: 'header',
      version: 1,
      appName: options.appName ?? 'openpeach-app',
      profile: options.profile ?? 'iphone-17-pro',
      createdAtIso: new Date().toISOString(),
    };
    this.lines.push(this.header);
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
    this.lines.push(entry);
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
    this.lines.push(entry);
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
    this.lines.push(entry);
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
    return this.lines.map((line) => JSON.stringify(line)).join('\n') + '\n';
  }

  getStats(): {
    commitCount: number;
    inputCount: number;
    networkCount: number;
    byteSize: number;
    durationMs: number;
  } {
    const jsonl = this.toJSONL();
    const lastCommit = this.commits[this.commits.length - 1];
    const firstCommit = this.commits[0];
    const durationMs =
      lastCommit && firstCommit ? Math.max(0, lastCommit.timestampMs - firstCommit.timestampMs) : 0;

    return {
      commitCount: this.commits.length,
      inputCount: this.inputs.length,
      networkCount: this.network.length,
      byteSize: new TextEncoder().encode(jsonl).byteLength,
      durationMs: Math.round(durationMs * 1000) / 1000,
    };
  }

  static parseJSONL(jsonl: string): OprecRecording {
    const rawLines = jsonl
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    let header: OprecHeader | null = null;
    const inputs: OprecInputEntry[] = [];
    const commits: OprecCommitEntry[] = [];
    const network: OprecNetworkEntry[] = [];

    for (const raw of rawLines) {
      const parsed = JSON.parse(raw) as OprecLine;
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
   * Reconstructs the scene at the given commit index by walking forward
   * from the nearest preceding keyframe.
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

    // Find nearest preceding keyframe
    let startIdx = clampedIdx;
    while (startIdx > 0 && !commits[startIdx].diff.isKeyframe) {
      startIdx -= 1;
    }

    let scene: SerializableSceneNode | null = null;
    for (let i = startIdx; i <= clampedIdx; i++) {
      scene = applySceneDiff(scene, commits[i].diff);
    }

    const target = commits[clampedIdx];
    return {
      commitIndex: clampedIdx,
      frameNumber: target.frameNumber,
      timestampMs: target.timestampMs,
      sceneHash: target.sceneHash,
      scene,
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
      targetCommit =
        [...commits].reverse().find((c) => c.frameNumber <= options.frameNumber!) ?? commits[0];
    } else if (options.timestampMs !== undefined) {
      targetCommit =
        [...commits].reverse().find((c) => c.timestampMs <= options.timestampMs!) ?? commits[0];
    } else {
      targetCommit = lastCommit;
    }

    const targetFrameNumber = targetCommit?.frameNumber ?? 1;
    const targetTimestampMs = targetCommit?.timestampMs ?? 0;

    const { app, loop } = options.createSession();
    const anyLoop = loop as any;

    // Group recorded inputs that occurred at or before targetFrameNumber
    const eligibleInputs = this.recording.inputs
      .filter((inp) => inp.frameNumber <= targetFrameNumber && inp.timestampMs <= targetTimestampMs)
      .sort((a, b) => a.frameNumber - b.frameNumber || a.seq - b.seq);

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
        anyLoop.enqueueInput({ ...inp.event, timestampMs: anyLoop.displayTimestampMs });
        replayedInputs += 1;
      }
    }

    while ((anyLoop.frameNumber ?? 0) < targetFrameNumber) {
      const nextFrameNumber = (anyLoop.frameNumber ?? 0) + 1;
      const frameInputs = inputsByFrame.get(nextFrameNumber);
      if (frameInputs) {
        for (const inp of frameInputs) {
          anyLoop.enqueueInput({ ...inp.event, timestampMs: anyLoop.displayTimestampMs });
          replayedInputs += 1;
        }
      }
      anyLoop.step();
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
