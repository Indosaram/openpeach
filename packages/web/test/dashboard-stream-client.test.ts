import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { PlayoutBuffer, type PlayoutPacket } from '../../streaming/src/playout.ts';
import {
  applySceneDiff as sharedApplySceneDiff,
  decodeSceneDiffBinary as sharedDecodeSceneDiffBinary,
  encodeSceneDiff,
  encodeSceneDiffBinary,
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
  isBinarySceneDiffFrame(bytes: Uint8Array): boolean;
  decodeSceneDiffBinary(input: Uint8Array | ArrayBuffer): SceneDiffPacket;
  decodeWebSocketMessage(data: string | ArrayBuffer | ArrayBufferView): any;
}

/** Evaluates the exact stream-client block the dashboard page runs. */
function loadDashboardStreamClient(): DashboardStreamClient {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  const match = html.match(/\/\/ <dashboard-stream-client>\n([\s\S]*?)\/\/ <\/dashboard-stream-client>/);
  if (!match) throw new Error('index.html has no <dashboard-stream-client> block');
  return new Function(
    `${match[1]}\nreturn { createPlayoutBuffer, applySceneDiff, isBinarySceneDiffFrame, decodeSceneDiffBinary, decodeWebSocketMessage };`
  )() as DashboardStreamClient;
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

  test('decodeSceneDiffBinary and decodeWebSocketMessage match shared OPSD v1 codec and feed applySceneDiff', () => {
    const prev = list([['a', 'Alpha 🚀'], ['b.c', 'Bravo']]);
    const next = list([['new', 'Inserted 한글'], ['a', 'Alpha 🚀'], ['b.c', 'Bravo (edited)']]);
    const keyframe = encodeSceneDiff(null, prev, {
      ...diffOptions(1, 'keyed'),
      accessibilityTree: { role: 'root', children: [{ role: 'text', label: 'Alpha 🚀' }] },
    });
    const diff = encodeSceneDiff(prev, next, diffOptions(2, 'keyed'));

    const kfBin = encodeSceneDiffBinary(keyframe);
    const diffBin = encodeSceneDiffBinary(diff);

    expect(client.isBinarySceneDiffFrame(kfBin)).toBe(true);
    expect(client.isBinarySceneDiffFrame(new TextEncoder().encode('{"type":"role_assigned"}'))).toBe(false);

    // ArrayBuffer and Uint8Array binary frames decode identically to shared decoder
    const kfArrayBuf = new Uint8Array(kfBin).buffer;
    const kfDecoded = client.decodeWebSocketMessage(kfArrayBuf);
    const diffDecoded = client.decodeWebSocketMessage(diffBin);
    expect(kfDecoded).toEqual(sharedDecodeSceneDiffBinary(kfBin));
    expect(kfDecoded).toEqual(keyframe);
    expect(diffDecoded).toEqual(sharedDecodeSceneDiffBinary(diffBin));
    expect(diffDecoded).toEqual(diff);

    // Text JSON control messages still decode cleanly
    expect(client.decodeWebSocketMessage(JSON.stringify({ type: 'role_assigned', role: 'controller' }))).toEqual({
      type: 'role_assigned',
      role: 'controller',
    });

    // End-to-end binary decode -> applySceneDiff reconstructs exact scene
    const scene1 = client.applySceneDiff(null, kfDecoded);
    const scene2 = client.applySceneDiff(scene1, diffDecoded);
    expect(scene2).toEqual(stripSceneCallbacks(next));
  });

  test('live WebSocket OPSD v1 binary frame round-trip alongside legacy JSON client', async () => {
    const prev = list([['a', 'Alpha'], ['b', 'Bravo']]);
    const next = list([['a', 'Alpha'], ['b', 'Bravo Updated'], ['c', 'Charlie']]);
    const keyframe = encodeSceneDiff(null, prev, diffOptions(1, 'positional'));
    const diff = encodeSceneDiff(prev, next, diffOptions(2, 'positional'));

    const server = Bun.serve<{ encoding: 'json' | 'binary' }>({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/ws') {
          const encoding = url.searchParams.get('encoding') === 'binary' ? 'binary' : 'json';
          if (srv.upgrade(req, { data: { encoding } })) return undefined;
          return new Response('Upgrade failed', { status: 400 });
        }
        return new Response('ok');
      },
      websocket: {
        open(ws) {
          ws.subscribe(ws.data.encoding === 'binary' ? 'scene-binary' : 'scene-text');
          if (ws.data.encoding === 'binary') {
            ws.sendBinary(encodeSceneDiffBinary(keyframe));
          } else {
            ws.send(JSON.stringify(keyframe));
          }
        },
        message() {},
      },
    });

    try {
      const binMessages: Array<{ isBinary: boolean; msg: any }> = [];
      const jsonMessages: Array<{ isBinary: boolean; msg: any }> = [];

      const connectClient = (
        url: string,
        sink: Array<{ isBinary: boolean; msg: any }>
      ): Promise<WebSocket> =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(url);
          ws.binaryType = 'arraybuffer';
          ws.onopen = () => resolve(ws);
          ws.onerror = () => reject(new Error(`WS failed: ${url}`));
          ws.onmessage = (ev) => {
            const isBinary = ev.data instanceof ArrayBuffer || ArrayBuffer.isView(ev.data);
            sink.push({ isBinary, msg: client.decodeWebSocketMessage(ev.data) });
          };
        });

      const binWs = await connectClient(`ws://127.0.0.1:${server.port}/ws?encoding=binary`, binMessages);
      const jsonWs = await connectClient(`ws://127.0.0.1:${server.port}/ws`, jsonMessages);

      // Wait for initial keyframes
      const waitCount = async (arr: unknown[], target: number) => {
        const deadline = Date.now() + 2000;
        while (arr.length < target && Date.now() < deadline) {
          await Bun.sleep(10);
        }
        expect(arr.length).toBeGreaterThanOrEqual(target);
      };

      await waitCount(binMessages, 1);
      await waitCount(jsonMessages, 1);

      // Broadcast incremental diff to both topics
      server.publish('scene-binary', encodeSceneDiffBinary(diff));
      server.publish('scene-text', JSON.stringify(diff));

      await waitCount(binMessages, 2);
      await waitCount(jsonMessages, 2);

      // Binary client received true binary OPSD frames; legacy client received JSON text frames
      expect(binMessages[0].isBinary).toBe(true);
      expect(binMessages[1].isBinary).toBe(true);
      expect(jsonMessages[0].isBinary).toBe(false);
      expect(jsonMessages[1].isBinary).toBe(false);

      // Decoded packets are 100% identical across binary and JSON transports
      expect(binMessages[0].msg).toEqual(jsonMessages[0].msg);
      expect(binMessages[1].msg).toEqual(jsonMessages[1].msg);

      const reconstructedBin = client.applySceneDiff(
        client.applySceneDiff(null, binMessages[0].msg),
        binMessages[1].msg
      );
      expect(reconstructedBin).toEqual(stripSceneCallbacks(next));

      binWs.close();
      jsonWs.close();
    } finally {
      server.stop(true);
    }
  });

  test('TextInput focus, caret, selection, and IME composingText survive OPSD v1 binary diff round-trip', () => {
    const prev = {
      type: 'View',
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 402, height: 874 },
      presentationRect: { x: 0, y: 0, width: 402, height: 874 },
      children: [
        {
          type: 'TextInput',
          testID: 'task-input',
          text: '',
          placeholder: 'Add item...',
          focused: false,
          selectionStart: 0,
          selectionEnd: 0,
          caretVisible: false,
          composingText: '',
          modelRect: { x: 18, y: 300, width: 284, height: 38 },
          presentationRect: { x: 18, y: 300, width: 284, height: 38 },
          children: [],
        },
      ],
    };
    const next = {
      ...prev,
      children: [
        {
          ...prev.children[0],
          text: '안녕',
          focused: true,
          selectionStart: 2,
          selectionEnd: 2,
          caretVisible: true,
          composingText: '하',
        },
      ],
    };

    const kfBin = encodeSceneDiffBinary(encodeSceneDiff(null, prev, diffOptions(1, 'keyed')));
    const diffPkt = encodeSceneDiff(prev, next, diffOptions(2, 'keyed'));
    expect(diffPkt.patches.length).toBeGreaterThan(0);
    const diffBin = encodeSceneDiffBinary(diffPkt);

    const kfDecoded = client.decodeSceneDiffBinary(kfBin);
    const diffDecoded = client.decodeSceneDiffBinary(diffBin);
    expect(diffDecoded).toEqual(sharedDecodeSceneDiffBinary(diffBin));

    const scene1 = client.applySceneDiff(null, kfDecoded);
    const scene2 = client.applySceneDiff(scene1, diffDecoded);
    expect(scene2).toEqual(stripSceneCallbacks(next));
    if (!scene2) {
      throw new Error('Expected scene2 to be non-null');
    }
    expect(scene2.children[0].focused).toBe(true);
    expect(scene2.children[0].caretVisible).toBe(true);
    expect(scene2.children[0].selectionStart).toBe(2);
    expect(scene2.children[0].selectionEnd).toBe(2);
    expect(scene2.children[0].composingText).toBe('하');
  });
});
