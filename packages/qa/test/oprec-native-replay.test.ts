import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { NativeOsEventSpec } from '../src/native-verify-types';
import {
  DEFAULT_REPLAY_SPEED,
  MAX_REPLAY_SPEED,
  MIN_REPLAY_SPEED,
  OprecNativeReplayer,
  OprecParseError,
  clampReplaySpeed,
  compileOprecToNativePlan,
  parseOprecForNativeReplay,
  type NativeReplaySkippedRecord,
  type NativeReplayUiInputAction,
} from '../src/oprec-native-replay';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeHeaderLine(profile = 'iphone-17-pro'): string {
  return JSON.stringify({
    kind: 'header',
    version: 1,
    appName: 'LandmarksTest',
    profile,
    createdAtIso: '2026-12-18T00:00:00.000Z',
  });
}

function makeCommitLine(opts: {
  seq: number;
  timestampMs: number;
  frameNumber: number;
  isKeyframe: boolean;
  sceneHash?: string;
  viewport?: { width: number; height: number };
}): string {
  return JSON.stringify({
    kind: 'commit',
    seq: opts.seq,
    timestampMs: opts.timestampMs,
    frameNumber: opts.frameNumber,
    sceneHash: opts.sceneHash ?? `hash-${opts.frameNumber}`,
    diff: {
      type: 'scene_diff',
      seq: opts.seq,
      frameNumber: opts.frameNumber,
      displayTimestampMs: opts.timestampMs,
      sentAtMs: opts.timestampMs,
      sceneHash: opts.sceneHash ?? `hash-${opts.frameNumber}`,
      isKeyframe: opts.isKeyframe,
      inMotion: false,
      patches: [],
      springs: [],
      damageRects: [],
      ...(opts.viewport
        ? {
            fullScene: {
              type: 'View',
              modelRect: { x: 0, y: 0, width: opts.viewport.width, height: opts.viewport.height },
              children: [],
            },
          }
        : {}),
    },
  });
}

describe('parseOprecForNativeReplay', () => {
  test('parses header, input, commit, network, os_event, and checkpoint entries', () => {
    const jsonl = [
      makeHeaderLine('iphone-17-pro'),
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 100,
        event: { kind: 'openurl', url: 'myapp://landmarks/42' },
      }),
      JSON.stringify({
        kind: 'os_event',
        seq: 2,
        timestampMs: 250,
        event: { kind: 'location', lat: 37.3349, lon: -122.009 },
      }),
      JSON.stringify({
        kind: 'os_event',
        seq: 3,
        timestampMs: 300,
        event: { kind: 'privacy', action: 'grant', service: 'location' },
      }),
      JSON.stringify({
        kind: 'os_event',
        seq: 4,
        timestampMs: 350,
        event: { kind: 'push', payload: { aps: { alert: 'Hello' } } },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 5,
        timestampMs: 400,
        frameNumber: 12,
        event: { type: 'tap', x: 201, y: 437 },
      }),
      makeCommitLine({ seq: 6, timestampMs: 450, frameNumber: 12, isKeyframe: true }),
      JSON.stringify({
        kind: 'network',
        seq: 7,
        timestampMs: 460,
        url: 'https://api.example.com/landmarks',
        method: 'GET',
        status: 200,
        body: { ok: true },
      }),
      JSON.stringify({
        kind: 'checkpoint',
        seq: 8,
        timestampMs: 500,
        label: 'after-detail-load',
      }),
    ].join('\n');

    const parsed = parseOprecForNativeReplay(jsonl);
    expect(parsed.recording.header.appName).toBe('LandmarksTest');
    expect(parsed.recording.header.profile).toBe('iphone-17-pro');
    expect(parsed.osEvents).toHaveLength(4);
    expect(parsed.recording.inputs).toHaveLength(1);
    expect(parsed.recording.commits).toHaveLength(1);
    expect(parsed.recording.network).toHaveLength(1);
    expect(parsed.checkpoints).toHaveLength(1);
    expect(parsed.checkpoints![0]!.label).toBe('after-detail-load');
  });

  test('throws OprecParseError containing "line 4" on corrupt JSON at line 4 (preserving blank lines)', () => {
    const jsonl = [
      makeHeaderLine(),
      '',
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 100,
        event: { kind: 'openurl', url: 'myapp://home' },
      }),
      '{"kind": "os_event", BROKEN_JSON',
      makeCommitLine({ seq: 2, timestampMs: 200, frameNumber: 1, isKeyframe: true }),
    ].join('\n');

    let caught: unknown;
    try {
      parseOprecForNativeReplay(jsonl);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(OprecParseError);
    expect((caught as OprecParseError).lineNumber).toBe(4);
    expect((caught as OprecParseError).message).toContain('line 4');
  });

  test('validates os_event variants and reports exact 1-based line numbers on invalid entries', () => {
    const badLocation = [
      makeHeaderLine(),
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 100,
        event: { kind: 'location', lat: 120, lon: 0 },
      }),
    ].join('\n');
    expect(() => parseOprecForNativeReplay(badLocation)).toThrow(/line 2/);

    const badPrivacy = [
      makeHeaderLine(),
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 100,
        event: { kind: 'privacy', action: 'allow', service: 'camera' },
      }),
    ].join('\n');
    expect(() => parseOprecForNativeReplay(badPrivacy)).toThrow(/line 2/);

    const badPush = [
      makeHeaderLine(),
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 100,
        event: { kind: 'push', payload: 'not-an-object' },
      }),
    ].join('\n');
    expect(() => parseOprecForNativeReplay(badPush)).toThrow(/line 2/);

    const unknownKind = [
      makeHeaderLine(),
      JSON.stringify({ kind: 'mystery', seq: 1, timestampMs: 10 }),
    ].join('\n');
    expect(() => parseOprecForNativeReplay(unknownKind)).toThrow(/line 2/);

    const missingHeader = JSON.stringify({
      kind: 'os_event',
      seq: 1,
      timestampMs: 100,
      event: { kind: 'openurl', url: 'myapp://home' },
    });
    expect(() => parseOprecForNativeReplay(missingHeader)).toThrow(/missing header/i);
  });
});

describe('compileOprecToNativePlan', () => {
  test('sorts actions in timestamp order and scales tap/scroll coordinates accurately', () => {
    // Source profile iphone-17-pro is 402x874 logical points; target device is 804x1748 (exact 2x)
    const jsonl = [
      makeHeaderLine('iphone-17-pro'),
      JSON.stringify({
        kind: 'input',
        seq: 2,
        timestampMs: 300,
        frameNumber: 2,
        event: { type: 'scroll', x: 201, y: 437, deltaY: -120, testID: 'feed-list' },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 1,
        timestampMs: 100,
        frameNumber: 1,
        event: { type: 'tap', x: 100.5, y: 218.5 },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 3,
        timestampMs: 450,
        frameNumber: 3,
        event: { type: 'text', value: 'Yosemite', testID: 'search-input' },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 4,
        timestampMs: 500,
        frameNumber: 4,
        event: { type: 'key', key: 'Enter', shiftKey: false },
      }),
      makeCommitLine({ seq: 5, timestampMs: 500, frameNumber: 4, isKeyframe: false }),
      makeCommitLine({ seq: 6, timestampMs: 600, frameNumber: 5, isKeyframe: true }),
    ].join('\n');

    const parsed = parseOprecForNativeReplay(jsonl);
    const plan = compileOprecToNativePlan(parsed, { width: 804, height: 1748 });

    // 4 inputs + 1 keyframe commit (non-keyframe commit excluded)
    expect(plan).toHaveLength(5);
    expect(plan.map((a) => a.timestampMs)).toEqual([100, 300, 450, 500, 600]);
    expect(plan.map((a) => a.relativeTimestampMs)).toEqual([0, 200, 350, 400, 500]);

    const tap = plan[0]!;
    expect(tap.kind).toBe('ui_input');
    if (tap.kind === 'ui_input') {
      expect(tap.inputType).toBe('tap');
      expect(tap.x).toBe(201);
      expect(tap.y).toBe(437);
      expect(tap.normalizedX).toBe(0.25);
      expect(tap.normalizedY).toBe(0.25);
    }

    const scroll = plan[1]!;
    expect(scroll.kind).toBe('ui_input');
    if (scroll.kind === 'ui_input') {
      expect(scroll.inputType).toBe('scroll');
      expect(scroll.x).toBe(402);
      expect(scroll.y).toBe(874);
      expect(scroll.deltaY).toBe(-240);
      expect(scroll.testID).toBe('feed-list');
    }

    const text = plan[2]!;
    expect(text.kind).toBe('ui_input');
    if (text.kind === 'ui_input') {
      expect(text.inputType).toBe('text');
      expect(text.text).toBe('Yosemite');
      expect(text.testID).toBe('search-input');
    }

    const key = plan[3]!;
    expect(key.kind).toBe('ui_input');
    if (key.kind === 'ui_input') {
      expect(key.inputType).toBe('key');
      expect(key.key).toBe('Enter');
      expect(key.modifiers?.shiftKey).toBe(false);
    }

    const cp = plan[4]!;
    expect(cp.kind).toBe('checkpoint');
  });

  test('uses commit fullScene.modelRect as source viewport when present and rejects invalid deviceSize', () => {
    const jsonl = [
      makeHeaderLine('custom-unknown-profile'),
      makeCommitLine({
        seq: 1,
        timestampMs: 0,
        frameNumber: 0,
        isKeyframe: true,
        viewport: { width: 200, height: 400 },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 2,
        timestampMs: 50,
        frameNumber: 1,
        event: { type: 'tap', x: 50, y: 100 },
      }),
    ].join('\n');

    const parsed = parseOprecForNativeReplay(jsonl);
    const plan = compileOprecToNativePlan(parsed, { width: 400, height: 800 });
    const tap = plan.find((a) => a.kind === 'ui_input');
    expect(tap?.kind).toBe('ui_input');
    if (tap?.kind === 'ui_input') {
      expect(tap.x).toBe(100);
      expect(tap.y).toBe(200);
    }

    expect(() => compileOprecToNativePlan(parsed, { width: 0, height: 800 })).toThrow(RangeError);
  });
});

describe('OprecNativeReplayer', () => {
  test('replays valid .oprec with os_event (openurl, location) + 2 keyframe commits in timestamp order', async () => {
    const dir = makeTempDir('oprec-replay-happy-');
    const oprecPath = path.join(dir, 'session.oprec');
    const outDir = path.join(dir, 'checkpoints');

    const jsonl = [
      makeHeaderLine('iphone-17-pro'),
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 100,
        event: { kind: 'openurl', url: 'landmarks://detail/turtle-rock' },
      }),
      makeCommitLine({ seq: 2, timestampMs: 200, frameNumber: 10, isKeyframe: true }),
      JSON.stringify({
        kind: 'os_event',
        seq: 3,
        timestampMs: 350,
        event: { kind: 'location', lat: 34.011286, lon: -116.166868 },
      }),
      makeCommitLine({ seq: 4, timestampMs: 400, frameNumber: 20, isKeyframe: false }),
      makeCommitLine({ seq: 5, timestampMs: 500, frameNumber: 30, isKeyframe: true }),
    ].join('\n');
    writeFileSync(oprecPath, jsonl, 'utf8');

    const callOrder: string[] = [];
    const injectedEvents: NativeOsEventSpec[] = [];
    const sleeps: number[] = [];

    const replayer = new OprecNativeReplayer({
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    const summary = await replayer.replayFile({
      oprecPath,
      udid: 'SIM-UDID-001',
      bundleId: 'com.example.landmarks',
      deviceSize: { width: 402, height: 874 },
      outDir,
      injectOsEvent: async (ev) => {
        injectedEvents.push(ev);
        callOrder.push(`os:${ev.kind}`);
      },
      captureCheckpoint: async (label, outPath) => {
        callOrder.push(`cp:${label}`);
        writeFileSync(outPath, 'PNG_BYTES', 'utf8');
      },
    });

    expect(summary.oprecPath).toBe(oprecPath);
    expect(summary.totalInputs).toBe(2);
    expect(summary.executedActions).toBe(2);
    expect(summary.skippedActions).toBe(0);
    expect(summary.checkpointsCaptured).toBe(2);
    expect(summary.checkpointPaths).toHaveLength(2);
    for (const cpPath of summary.checkpointPaths) {
      expect(existsSync(cpPath)).toBe(true);
      expect(cpPath.endsWith('.png')).toBe(true);
    }

    expect(injectedEvents).toEqual([
      { kind: 'openurl', url: 'landmarks://detail/turtle-rock' },
      { kind: 'location', lat: 34.011286, lon: -116.166868 },
    ]);
    expect(callOrder).toEqual([
      'os:openurl',
      'cp:keyframe-f10-s2',
      'os:location',
      'cp:keyframe-f30-s5',
    ]);
    // Relative timestamps: 0 -> 100 -> 250 -> 400 => sleeps 100, 150, 150
    expect(sleeps).toEqual([100, 150, 150]);
  });

  test('transparently increments skippedActions when tap/text/scroll occur without a touch driver', async () => {
    const dir = makeTempDir('oprec-replay-nodriver-');
    const oprecPath = path.join(dir, 'ui-only.oprec');
    const outDir = path.join(dir, 'checkpoints');

    const jsonl = [
      makeHeaderLine('iphone-17-pro'),
      JSON.stringify({
        kind: 'input',
        seq: 1,
        timestampMs: 10,
        frameNumber: 1,
        event: { type: 'tap', x: 100, y: 200 },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 2,
        timestampMs: 20,
        frameNumber: 2,
        event: { type: 'text', value: 'hello' },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 3,
        timestampMs: 30,
        frameNumber: 3,
        event: { type: 'scroll', x: 200, y: 400, deltaY: -80 },
      }),
    ].join('\n');
    writeFileSync(oprecPath, jsonl, 'utf8');

    const skippedRecords: NativeReplaySkippedRecord[] = [];
    const replayer = new OprecNativeReplayer({
      sleep: async () => {},
      onSkippedAction: (rec) => skippedRecords.push(rec),
    });

    const summary = await replayer.replayFile({
      oprecPath,
      udid: 'SIM-UDID-002',
      bundleId: 'com.example.app',
      deviceSize: { width: 402, height: 874 },
      outDir,
      injectOsEvent: async () => {},
      captureCheckpoint: async () => {},
    });

    expect(summary.totalInputs).toBe(3);
    expect(summary.executedActions).toBe(0);
    expect(summary.skippedActions).toBe(3);
    expect(skippedRecords).toHaveLength(3);
    expect(skippedRecords.map((r) => r.inputType)).toEqual(['tap', 'text', 'scroll']);
    for (const rec of skippedRecords) {
      expect(rec.reason.toLowerCase()).toContain('touch driver');
    }
  });

  test('dispatches tap/text/scroll via mock touch driver with scaled coordinates and handles declined actions', async () => {
    const dir = makeTempDir('oprec-replay-driver-');
    const oprecPath = path.join(dir, 'ui-driver.oprec');
    const outDir = path.join(dir, 'checkpoints');

    // Recorded on iphone-17-pro (402x874); replayed on 804x1748 (2x)
    const jsonl = [
      makeHeaderLine('iphone-17-pro'),
      JSON.stringify({
        kind: 'input',
        seq: 1,
        timestampMs: 100,
        frameNumber: 1,
        event: { type: 'tap', x: 201, y: 437 },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 2,
        timestampMs: 200,
        frameNumber: 2,
        event: { type: 'text', value: 'OpenPeach', testID: 'title' },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 3,
        timestampMs: 300,
        frameNumber: 3,
        event: { type: 'scroll', x: 100.5, y: 218.5, deltaY: -50 },
      }),
      JSON.stringify({
        kind: 'input',
        seq: 4,
        timestampMs: 400,
        frameNumber: 4,
        event: { type: 'blur' },
      }),
    ].join('\n');
    writeFileSync(oprecPath, jsonl, 'utf8');

    const dispatched: NativeReplayUiInputAction[] = [];
    const skippedRecords: NativeReplaySkippedRecord[] = [];
    const replayer = new OprecNativeReplayer({
      sleep: async () => {},
      onSkippedAction: (rec) => skippedRecords.push(rec),
      touchDriver: {
        dispatch: async (action) => {
          dispatched.push(action);
          // Decline `blur` to verify partial-skip accounting
          return action.inputType !== 'blur';
        },
      },
    });

    const summary = await replayer.replayFile({
      oprecPath,
      udid: 'SIM-UDID-003',
      bundleId: 'com.example.app',
      deviceSize: { width: 804, height: 1748 },
      outDir,
      injectOsEvent: async () => {},
      captureCheckpoint: async () => {},
    });

    expect(summary.totalInputs).toBe(4);
    expect(summary.executedActions).toBe(3);
    expect(summary.skippedActions).toBe(1);
    expect(skippedRecords).toHaveLength(1);
    expect(skippedRecords[0]!.inputType).toBe('blur');

    expect(dispatched).toHaveLength(4);
    expect(dispatched[0]!.x).toBe(402);
    expect(dispatched[0]!.y).toBe(874);
    expect(dispatched[1]!.text).toBe('OpenPeach');
    expect(dispatched[2]!.x).toBe(201);
    expect(dispatched[2]!.y).toBe(437);
    expect(dispatched[2]!.deltaY).toBe(-100);
  });

  test('clamps speedMultiplier to [0.25, 4.0] and scales sleep delays accordingly', async () => {
    expect(clampReplaySpeed(undefined)).toBe(DEFAULT_REPLAY_SPEED);
    expect(clampReplaySpeed(Number.NaN)).toBe(DEFAULT_REPLAY_SPEED);
    expect(clampReplaySpeed(0.01)).toBe(MIN_REPLAY_SPEED);
    expect(clampReplaySpeed(-5)).toBe(MIN_REPLAY_SPEED);
    expect(clampReplaySpeed(0.25)).toBe(0.25);
    expect(clampReplaySpeed(2.0)).toBe(2.0);
    expect(clampReplaySpeed(4.0)).toBe(4.0);
    expect(clampReplaySpeed(99)).toBe(MAX_REPLAY_SPEED);

    const dir = makeTempDir('oprec-replay-speed-');
    const oprecPath = path.join(dir, 'timing.oprec');
    const outDir = path.join(dir, 'checkpoints');

    const jsonl = [
      makeHeaderLine(),
      JSON.stringify({
        kind: 'os_event',
        seq: 1,
        timestampMs: 0,
        event: { kind: 'openurl', url: 'myapp://start' },
      }),
      JSON.stringify({
        kind: 'os_event',
        seq: 2,
        timestampMs: 1000,
        event: { kind: 'openurl', url: 'myapp://end' },
      }),
    ].join('\n');
    writeFileSync(oprecPath, jsonl, 'utf8');

    const runWithSpeed = async (speedMultiplier?: number): Promise<number[]> => {
      const waits: number[] = [];
      const replayer = new OprecNativeReplayer({
        sleep: async (ms) => {
          waits.push(ms);
        },
      });
      await replayer.replayFile({
        oprecPath,
        udid: 'SIM-UDID-004',
        bundleId: 'com.example.app',
        deviceSize: { width: 402, height: 874 },
        outDir,
        speedMultiplier,
        injectOsEvent: async () => {},
        captureCheckpoint: async () => {},
      });
      return waits;
    };

    // 1000ms / 0.25 = 4000ms (clamped from 0.05)
    expect(await runWithSpeed(0.05)).toEqual([4000]);
    // 1000ms / 4.0 = 250ms (clamped from 16)
    expect(await runWithSpeed(16)).toEqual([250]);
    // 1000ms / 1.0 = 1000ms (default)
    expect(await runWithSpeed(undefined)).toEqual([1000]);
    // 1000ms / 2.0 = 500ms
    expect(await runWithSpeed(2.0)).toEqual([500]);
  });

  test('does not increment checkpointsCaptured or record checkpointPaths when captureCheckpoint returns false', async () => {
    const dir = makeTempDir('oprec-replay-cp-fail-');
    const oprecPath = path.join(dir, 'checkpoints.oprec');
    const outDir = path.join(dir, 'checkpoints');

    const jsonl = [
      makeHeaderLine('iphone-17-pro'),
      JSON.stringify({ kind: 'checkpoint', seq: 1, timestampMs: 100, label: 'first-ok' }),
      JSON.stringify({ kind: 'checkpoint', seq: 2, timestampMs: 200, label: 'second-fail' }),
      JSON.stringify({ kind: 'checkpoint', seq: 3, timestampMs: 300, label: 'third-void' }),
    ].join('\n');
    writeFileSync(oprecPath, jsonl, 'utf8');

    const replayer = new OprecNativeReplayer({ sleep: async () => {} });
    const summary = await replayer.replayFile({
      oprecPath,
      udid: 'SIM-UDID-005',
      bundleId: 'com.example.app',
      deviceSize: { width: 402, height: 874 },
      outDir,
      injectOsEvent: async () => {},
      captureCheckpoint: async (label) => {
        if (label === 'first-ok') return true;
        if (label === 'second-fail') return false;
        // third-void returns undefined (void) -> treated as captured for backward compatibility
      },
    });

    expect(summary.checkpointsCaptured).toBe(2);
    expect(summary.checkpointPaths).toHaveLength(2);
    expect(summary.checkpointPaths[0]).toContain('checkpoint-001-first-ok.png');
    expect(summary.checkpointPaths[1]).toContain('checkpoint-002-third-void.png');
  });
});
