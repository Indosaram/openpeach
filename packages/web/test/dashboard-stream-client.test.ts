import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { PlayoutBuffer, type PlayoutPacket } from '../../streaming/src/playout.ts';
import {
  applySceneDiff as sharedApplySceneDiff,
  encodeSceneDiff,
  stripSceneCallbacks,
  type EncodeDiffOptions,
  type SceneDiffPacket,
  type SerializableSceneNode,
} from '../../streaming/src/protocol.ts';

const INDEX_HTML_PATH = path.resolve(import.meta.dir, '../public/index.html');

interface DashboardPlayoutResult<T> {
  immediate: T | null;
  flushed: T[];
  playoutAtMs: number;
  delayMs: number;
  bypassed: boolean;
  targetDelayMs: number;
}

interface DashboardPlayout<T> {
  computeMetrics(): { minTransitMs: number; p95JitterMs: number; targetDelayMs: number };
  push(packet: T, nowMs: number): DashboardPlayoutResult<T>;
  drain(nowMs: number): T[];
}

interface DashboardStreamClient {
  createPlayoutBuffer<T extends PlayoutPacket>(options?: { windowSize?: number; maxBufferMs?: number }): DashboardPlayout<T>;
  applySceneDiff(prev: SerializableSceneNode | null, packet: SceneDiffPacket): SerializableSceneNode | null;
}

/** Evaluates the exact stream-client block the dashboard page runs. */
function loadDashboardStreamClient(): DashboardStreamClient {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const match = html.match(/\/\/ <dashboard-stream-client>\n([\s\S]*?)\/\/ <\/dashboard-stream-client>/);
  if (!match) throw new Error('index.html has no <dashboard-stream-client> block');
  return new Function(`${match[1]}\nreturn { createPlayoutBuffer, applySceneDiff };`)() as DashboardStreamClient;
}

interface Packet extends PlayoutPacket {
  tag: string;
}

function packet(seq: number, sentAtMs: number, inMotion: boolean): Packet {
  return { seq, sentAtMs, inMotion, tag: `p${seq}` };
}

describe('dashboard stream client mirrors packages/streaming', () => {
  const client = loadDashboardStreamClient();

  test('caps only the jitter term: steady slow links keep minTransit in the target', () => {
    const shared = new PlayoutBuffer<Packet>();
    const dash = client.createPlayoutBuffer<Packet>();
    // 80ms steady transit with one 200ms spike: target = 80 + min(p95 jitter, 50).
    const transits = [80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 200];
    transits.forEach((transit, i) => {
      const sentAtMs = 1_000 + i * 16;
      shared.push(packet(i, sentAtMs, true), sentAtMs + transit);
      dash.push(packet(i, sentAtMs, true), sentAtMs + transit);
    });
    const expected = shared.computeMetrics();
    expect(dash.computeMetrics()).toEqual(expected);
    expect(expected.minTransitMs).toBe(80);
    expect(expected.targetDelayMs).toBe(80 + Math.min(50, expected.p95JitterMs));
    expect(expected.targetDelayMs).toBeGreaterThan(50);
  });

  test('idle bypass releases queued motion diffs in seq order before the idle commit', () => {
    const shared = new PlayoutBuffer<Packet>();
    const dash = client.createPlayoutBuffer<Packet>();
    // Warm up with jittery transits so motion commits get buffered, then deliver seq 12 before 11.
    const script: Array<[Packet, number]> = [
      [packet(1, 0, true), 10],
      [packet(2, 16, true), 60],
      [packet(3, 32, true), 45],
      [packet(12, 200, true), 215],
      [packet(11, 184, true), 230],
      [packet(13, 216, false), 240],
    ];
    for (const [pkt, receivedAt] of script) {
      const a = shared.push(pkt, receivedAt);
      const b = dash.push(pkt, receivedAt);
      expect({ ...b, targetDelayMs: undefined }).toEqual({ ...a, targetDelayMs: undefined });
    }
    const flushedAtIdle = dash.push(packet(14, 260, false), 270);
    expect(flushedAtIdle.flushed).toEqual([]);
    expect(flushedAtIdle.bypassed).toBe(true);
  });

  test('queued idle flush carries the buffered packets (not dropped)', () => {
    const dash = client.createPlayoutBuffer<Packet>();
    dash.push(packet(1, 0, true), 5);
    dash.push(packet(2, 16, true), 60);
    const queued = dash.push(packet(3, 32, true), 40);
    expect(queued.immediate).toBeNull();
    const idle = dash.push(packet(4, 48, false), 50);
    expect(idle.bypassed).toBe(true);
    expect(idle.flushed.map((p) => p.seq)).toEqual([3]);
    expect(dash.drain(Number.MAX_SAFE_INTEGER)).toEqual([]);
  });

  test('drain releases buffered motion diffs in seq order even when they arrive out of order', () => {
    const shared = new PlayoutBuffer<Packet>();
    const dash = client.createPlayoutBuffer<Packet>();
    const script: Array<[Packet, number]> = [
      [packet(1, 0, true), 5],
      [packet(2, 16, true), 61],
      [packet(4, 48, true), 60],
      [packet(3, 32, true), 70],
    ];
    for (const [pkt, receivedAt] of script) {
      shared.push(pkt, receivedAt);
      dash.push(pkt, receivedAt);
    }
    const sharedOut = shared.drainReady(Number.MAX_SAFE_INTEGER).map((p) => p.seq);
    expect(dash.drain(Number.MAX_SAFE_INTEGER).map((p) => p.seq)).toEqual(sharedOut);
    expect(sharedOut).toEqual([3, 4]);
  });

  function row(id: string, label: string, y: number): Record<string, unknown> {
    return {
      type: 'View',
      testID: id,
      modelRect: { x: 0, y, width: 402, height: 44 },
      children: [{ type: 'Text', text: label, modelRect: { x: 16, y: y + 12, width: 200, height: 20 }, children: [] }],
    };
  }

  function list(rows: Array<[string, string]>): Record<string, unknown> {
    return {
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 402, height: 874 },
      children: [
        { type: 'Text', text: 'Header', modelRect: { x: 16, y: 16, width: 120, height: 24 }, children: [] },
        {
          type: 'ScrollView',
          testID: 'list',
          modelRect: { x: 0, y: 60, width: 402, height: 700 },
          // Duplicate testIDs fall back to positional segments under the keyed scheme.
          children: [...rows.map(([id, label], i) => row(id, label, 60 + i * 44)), row('dup', 'A', 600), row('dup', 'B', 644)],
        },
      ],
    };
  }

  function diffOptions(seq: number, pathScheme: 'positional' | 'keyed'): EncodeDiffOptions {
    return { seq, frameNumber: seq, displayTimestampMs: seq * 16, sceneHash: `scene-${seq}`, pathScheme };
  }

  for (const pathScheme of ['positional', 'keyed'] as const) {
    test(`applySceneDiff reconstructs ${pathScheme} diffs exactly like the shared applier`, () => {
      const prev = list([['a', 'Alpha'], ['b.c', 'Bravo']]);
      const next = list([['new', 'Inserted'], ['a', 'Alpha'], ['b.c', 'Bravo (edited)']]);
      const keyframe = encodeSceneDiff(null, prev, diffOptions(1, pathScheme));
      const diff = encodeSceneDiff(prev, next, diffOptions(2, pathScheme));
      expect(diff.isKeyframe).toBe(false);
      expect(diff.pathScheme).toBe(pathScheme);

      const dashPrev = client.applySceneDiff(null, keyframe);
      const dashNext = client.applySceneDiff(dashPrev, diff);
      const sharedNext = sharedApplySceneDiff(sharedApplySceneDiff(null, keyframe), diff);
      expect(dashNext).toEqual(sharedNext);
      expect(dashNext).toEqual(stripSceneCallbacks(next));
    });
  }

  test('legacy packets without pathScheme are treated as positional', () => {
    const prev = list([['a', 'Alpha']]);
    const next = list([['a', 'Alpha'], ['b', 'Bravo']]);
    const diff = encodeSceneDiff(prev, next, diffOptions(2, 'positional'));
    const { pathScheme: _omitted, ...legacy } = diff;
    const dashNext = client.applySceneDiff(stripSceneCallbacks(prev), legacy as SceneDiffPacket);
    expect(dashNext).toEqual(stripSceneCallbacks(next));
  });
});
