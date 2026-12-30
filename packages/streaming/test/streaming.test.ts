import { describe, expect, test } from 'bun:test';
import {
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
  findByTestId,
  type LayoutNode,
} from '../../core/src/index.js';
import { createCounterApp } from '../../../examples/counter-app/app.ts';
import {
  PlayoutBuffer,
  SceneRecorder,
  GoLiveResumer,
  SessionRoleManager,
  applySceneDiff,
  encodeSceneDiff,
  stripSceneCallbacks,
} from '../src/index.ts';

function mustFindByTestId(scene: LayoutNode | null, testID: string): LayoutNode {
  const node = findByTestId(scene, testID);
  if (!node) throw new Error(`testID "${testID}" not found in scene`);
  return node;
}

describe('CPU-only scene streaming protocol', () => {
  test('encodes keyframe and incremental diffs with spring descriptors and damage rects', () => {
    const app = createCounterApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });

    const initialScene = loop.scene;
    const keyframe = encodeSceneDiff(null, initialScene, {
      seq: 1,
      frameNumber: loop.frameNumber,
      displayTimestampMs: loop.displayTimestampMs,
      sceneHash: loop.computeSceneHash(),
      sentAtMs: 1000,
      springStates: loop.springs,
    });

    expect(keyframe.isKeyframe).toBe(true);
    expect(keyframe.fullScene).toBeTruthy();
    expect(keyframe.patches.length).toBe(0);

    // Tap +1 Increment to mutate counter text and trigger spring animation on counter-card
    const incBtn = mustFindByTestId(loop.scene, 'btn-inc');
    expect(incBtn).toBeTruthy();
    loop.enqueueInput({
      type: 'tap',
      x: incBtn.presentationRect.x + incBtn.presentationRect.width / 2,
      y: incBtn.presentationRect.y + incBtn.presentationRect.height / 2,
    });
    const nextFrame = loop.step();

    const diff = encodeSceneDiff(initialScene, nextFrame.scene, {
      seq: 2,
      frameNumber: nextFrame.frameNumber,
      displayTimestampMs: nextFrame.displayTimestampMs,
      sceneHash: nextFrame.sceneHash,
      sentAtMs: 1016,
      springStates: loop.springs,
    });

    expect(diff.isKeyframe).toBe(false);
    expect(diff.fullScene).toBeUndefined();
    expect(diff.patches.length).toBeGreaterThan(0);
    expect(diff.damageRects.length).toBeGreaterThan(0);
    expect(diff.inMotion).toBe(true);
    expect(diff.springs.length).toBeGreaterThan(0);
    expect(diff.springs.some((s) => s.nodeKey === 'counter-card')).toBe(true);

    // Round-trip reconstruction matches stripped nextScene identically
    const reconstructedKey = applySceneDiff(null, keyframe);
    const reconstructedNext = applySceneDiff(reconstructedKey, diff);
    expect(reconstructedNext).toEqual(stripSceneCallbacks(nextFrame.scene));
  });

  test('keys list children by testID so inserting at the top only sends the new row', () => {
    const row = (id: string) => ({ type: 'Text', testID: id, text: `Row ${id}`, children: [{ type: 'Text', text: id }] });
    const list = (ids: string[]) => ({ type: 'ScrollView', testID: 'list', children: ids.map(row) });
    const before = list(['a', 'b', 'c', 'd', 'e']);
    const after = list(['z', 'a', 'b', 'c', 'd', 'e']);
    const meta = { seq: 2, frameNumber: 2, displayTimestampMs: 16, sceneHash: '' };

    const keyframe = encodeSceneDiff(null, before, { ...meta, seq: 1 });
    const diff = encodeSceneDiff(before, after, meta);
    expect(diff.pathScheme).toBe('keyed');
    // Parent's shallow record (new child order) + new row + its child
    expect(diff.patches.map((p) => p.path).sort()).toEqual(['0', '0.~z', '0.~z.0']);
    expect(applySceneDiff(applySceneDiff(null, keyframe), diff)).toEqual(stripSceneCallbacks(after));

    // Legacy positional packets (no pathScheme on the wire) still apply
    const positional = encodeSceneDiff(before, after, { ...meta, pathScheme: 'positional' });
    expect(positional.patches.length).toBeGreaterThan(10);
    const { pathScheme: _omitted, ...legacy } = positional;
    expect(applySceneDiff(stripSceneCallbacks(before), legacy)).toEqual(stripSceneCallbacks(after));

    // Duplicate and dotted testIDs fall back / escape safely
    const dup = { type: 'View', children: [row('x.y'), row('dup'), row('dup')] };
    const dupNext = { type: 'View', children: [row('new'), row('x.y'), row('dup'), row('dup')] };
    const dupDiff = encodeSceneDiff(dup, dupNext, meta);
    expect(applySceneDiff(stripSceneCallbacks(dup), dupDiff)).toEqual(stripSceneCallbacks(dupNext));
  });

  test('merges overlapping and contained damage rects and accounts for scale', () => {
    const box = (testID: string, rect: { x: number; y: number; width: number; height: number }, text: string, scale = 1) => ({
      type: 'View',
      testID,
      text,
      presentationRect: rect,
      presentationTransform: { translateX: 0, translateY: 0, scale, opacity: 1 },
      children: [],
    });
    const scene = (t: string, scale = 1) => ({
      type: 'View',
      children: [
        box('outer', { x: 0, y: 0, width: 100, height: 100 }, t),
        box('inner', { x: 10, y: 10, width: 20, height: 20 }, t),
        box('overlap', { x: 50, y: 0, width: 100, height: 100 }, t),
        box('far', { x: 400, y: 400, width: 10, height: 10 }, t, scale),
      ],
    });
    const diff = encodeSceneDiff(scene('a'), scene('b', 2), { seq: 2, frameNumber: 2, displayTimestampMs: 16, sceneHash: '' });
    expect(diff.damageRects).toContainEqual({ x: 0, y: 0, width: 150, height: 100 });
    // Scaled 2x about its center: prev 10x10 contained in the 20x20 next rect
    expect(diff.damageRects).toContainEqual({ x: 395, y: 395, width: 20, height: 20 });
    expect(diff.damageRects.length).toBe(2);
  });

  test('enforces single controller lock, spectator viewers, and failover promotion', () => {
    const roles = new SessionRoleManager();

    const c1 = roles.connect('client-1');
    expect(c1.role).toBe('controller');
    expect(c1.controllerId).toBe('client-1');
    expect(c1.spectatorCount).toBe(0);

    const c2 = roles.connect('client-2');
    expect(c2.role).toBe('spectator');
    expect(c2.controllerId).toBe('client-1');
    expect(c2.spectatorCount).toBe(1);

    expect(roles.canSendInput('client-1')).toBe(true);
    expect(roles.canSendInput('client-2')).toBe(false);

    // Non-forced claim fails while controller holds lock
    const denied = roles.claimControl('client-2', false);
    expect(denied.granted).toBe(false);
    expect(denied.controllerId).toBe('client-1');

    // Release and claim succeeds
    expect(roles.releaseControl('client-1')).toBe(true);
    const granted = roles.claimControl('client-2', false);
    expect(granted.granted).toBe(true);
    expect(roles.canSendInput('client-2')).toBe(true);
    expect(roles.canSendInput('client-1')).toBe(false);

    // Controller disconnect auto-promotes remaining spectator
    const disc = roles.disconnect('client-2');
    expect(disc.promotedClientId).toBe('client-1');
    expect(roles.canSendInput('client-1')).toBe(true);
  });
});

describe('PlayoutBuffer (Peach Section 10)', () => {
  test('computes minTransit + p95Jitter, buffers active motion, and caps delay at 50ms', () => {
    const buf = new PlayoutBuffer({ windowSize: 20, maxBufferMs: 50 });

    // Seed transit samples: min = 8ms, most around 10-14ms, 19th sample = 24ms (jitter=16ms)
    const transits = [
      8, 10, 11, 10, 12, 9, 11, 13, 10, 12,
      11, 10, 14, 12, 9, 11, 10, 13, 24, 10,
    ];
    for (const t of transits) {
      buf.recordTransit(t);
    }

    const metrics = buf.computeMetrics();
    expect(metrics.minTransitMs).toBe(8);
    expect(metrics.p95JitterMs).toBe(6); // sorted jitters: 19th of 20 (idx 18) is 14-8 = 6ms
    expect(metrics.targetDelayMs).toBe(14); // 8 + 6 = 14ms <= 50ms

    // Active motion packet arriving fast (transit = 8ms) should be buffered until sentAt + 14ms
    const res = buf.push({ seq: 1, sentAtMs: 1000, inMotion: true }, 1008);
    expect(res.bypassed).toBe(false);
    expect(res.immediate).toBeNull();
    expect(res.playoutAtMs).toBe(1014);
    expect(res.delayMs).toBe(6);

    expect(buf.drainReady(1012)).toEqual([]);
    const ready = buf.drainReady(1014);
    expect(ready.length).toBe(1);
    expect(ready[0].seq).toBe(1);

    // Extreme network jitter caps only the jitter component at 50ms: 30 + min(80, 50)
    const highJitter = new PlayoutBuffer({ windowSize: 10, maxBufferMs: 50 });
    for (const t of [30, 35, 40, 80, 95, 110]) {
      highJitter.recordTransit(t);
    }
    expect(highJitter.computeMetrics().p95JitterMs).toBe(80);
    expect(highJitter.computeMetrics().targetDelayMs).toBe(80);
  });

  test('keeps smoothing jitter on a slow link (80 +/- 10ms transit)', () => {
    const buf = new PlayoutBuffer({ windowSize: 60, maxBufferMs: 50 });
    let buffered = 0;
    for (let i = 0; i < 120; i++) {
      const sentAtMs = i * 16;
      const transitMs = 70 + ((i * 7) % 21); // 70..90ms
      const res = buf.push({ seq: i, sentAtMs, inMotion: true }, sentAtMs + transitMs);
      if (res.immediate === null) {
        buffered += 1;
        // Delay applied = target - transit, landing every packet at sentAt + target
        expect(res.delayMs).toBeCloseTo(buf.computeMetrics().targetDelayMs - transitMs, 3);
      }
    }
    const metrics = buf.computeMetrics();
    expect(metrics.minTransitMs).toBe(70);
    expect(metrics.targetDelayMs).toBe(70 + metrics.p95JitterMs);
    expect(buffered).toBeGreaterThan(100);
  });

  test('idle bypass flushes queued incremental diffs in order instead of dropping them', () => {
    const mk = (y: number, text: string) => ({
      type: 'View',
      children: [
        { type: 'Text', text, presentationRect: { x: 0, y, width: 10, height: 10 } },
        { type: 'View', scrollOffset: y },
      ],
    });
    const s0 = mk(0, 'a');
    const s1 = mk(10, 'a');
    const s2 = mk(10, 'b');
    const meta = (seq: number) => ({ seq, frameNumber: seq, displayTimestampMs: seq * 16, sceneHash: '', sentAtMs: seq * 16 });
    const key = encodeSceneDiff(null, s0, meta(1));
    const d1 = encodeSceneDiff(s0, s1, meta(2));
    const d2 = encodeSceneDiff(s1, s2, meta(3));
    expect(d1.inMotion).toBe(true);
    expect(d2.inMotion).toBe(false);

    const buf = new PlayoutBuffer<typeof d1>({ maxBufferMs: 50 });
    buf.recordTransit(5);
    buf.recordTransit(30);
    let client = applySceneDiff(null, key);
    const r1 = buf.push(d1, 37);
    expect(r1.immediate).toBeNull();
    const r2 = buf.push(d2, 54);
    expect(r2.bypassed).toBe(true);
    expect(r2.flushed.map((p) => p.seq)).toEqual([2]);
    for (const p of [...r2.flushed, r2.immediate!]) client = applySceneDiff(client, p);
    expect(buf.drainReady(Number.MAX_SAFE_INTEGER)).toEqual([]);
    expect(client?.children[1].scrollOffset).toBe(10);
    expect(client).toEqual(stripSceneCallbacks(s2));
  });

  test('never plays a later seq before an earlier one when the target delay shrinks', () => {
    const buf = new PlayoutBuffer({ windowSize: 3, maxBufferMs: 50 });
    // Large jitter while seq 1 arrives, then the window slides to a tight link.
    buf.recordTransit(10);
    buf.recordTransit(50);
    const first = buf.push({ seq: 1, sentAtMs: 100, inMotion: true }, 112);
    buf.recordTransit(10);
    buf.recordTransit(10);
    const second = buf.push({ seq: 2, sentAtMs: 110, inMotion: true }, 121);
    expect(second.playoutAtMs).toBeGreaterThanOrEqual(first.playoutAtMs);
    expect(buf.nextPlayoutAtMs()).toBe(first.playoutAtMs);
    expect(buf.drainReady(second.playoutAtMs).map((p) => p.seq)).toEqual([1, 2]);
  });

  test('bypasses buffering delay when idle for zero-latency tap feedback', () => {
    const buf = new PlayoutBuffer({ windowSize: 20, maxBufferMs: 50 });
    for (const t of [10, 12, 15, 22, 28, 30]) {
      buf.recordTransit(t);
    }

    // Queue a motion packet first
    const motionRes = buf.push({ seq: 1, sentAtMs: 2000, inMotion: true }, 2010);
    expect(motionRes.immediate).toBeNull();
    expect(buf.getStats().bufferedCount).toBe(1);

    // Idle commit bypasses buffer immediately with 0ms delay
    const idleRes = buf.push({ seq: 2, sentAtMs: 2020, inMotion: false }, 2030);
    expect(idleRes.bypassed).toBe(true);
    expect(idleRes.delayMs).toBe(0);
    expect(idleRes.immediate?.seq).toBe(2);
    expect(idleRes.flushed.map((p) => p.seq)).toEqual([1]);
    expect(buf.getStats().bufferedCount).toBe(0);
    expect(buf.getStats().bypassedCount).toBe(1);
  });
});

describe('.oprec SceneRecorder & GoLiveResumer', () => {
  test('records compact zero-pixel JSONL, scrubs accurately, and executes Go-Live Resume', () => {
    const app = createCounterApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const recorder = new SceneRecorder({ appName: 'counter-app', profile: 'iphone-17-pro' });

    const commitCurrent = () => {
      recorder.recordCommit({
        frameNumber: loop.frameNumber,
        displayTimestampMs: loop.displayTimestampMs,
        sceneHash: loop.computeSceneHash(),
        scene: loop.scene,
        accessibilityTree: buildAccessibilityTree(loop.scene),
        springStates: loop.springs,
      });
    };

    const dispatchAndRecord = (event: any) => {
      loop.enqueueInput(event);
      const frame = loop.step();
      recorder.recordInput(event, frame.frameNumber, frame.displayTimestampMs);
      commitCurrent();
      return frame;
    };

    // Frame 1: initial mount
    commitCurrent();
    recorder.recordNetworkResponse({
      url: '/api/tasks',
      method: 'GET',
      status: 200,
      body: { items: ['Seed task'] },
      timestampMs: loop.displayTimestampMs,
    });

    // Action 1: tap +1 Increment
    const incBtn = mustFindByTestId(loop.scene, 'btn-inc');
    dispatchAndRecord({
      type: 'tap',
      x: incBtn.presentationRect.x + incBtn.presentationRect.width / 2,
      y: incBtn.presentationRect.y + incBtn.presentationRect.height / 2,
    });
    for (let i = 0; i < 4; i++) {
      loop.step();
      commitCurrent();
    }

    // Action 2: type task & add it
    dispatchAndRecord({ type: 'text', testID: 'task-input', value: 'Resume Test Task' });
    const addBtn = mustFindByTestId(loop.scene, 'btn-add-task');
    const afterAddFrame = dispatchAndRecord({
      type: 'tap',
      x: addBtn.presentationRect.x + addBtn.presentationRect.width / 2,
      y: addBtn.presentationRect.y + addBtn.presentationRect.height / 2,
    });
    for (let i = 0; i < 3; i++) {
      loop.step();
      commitCurrent();
    }

    const checkpointFrame = loop.frameNumber;
    const checkpointTimestamp = loop.displayTimestampMs;
    const checkpointHash = loop.computeSceneHash();
    expect(app.state.count).toBe(1);
    expect(app.state.tasks[0]).toBe('Resume Test Task');

    // Action 3: tap Reset (later in timeline)
    const resetBtn = mustFindByTestId(loop.scene, 'btn-reset');
    dispatchAndRecord({
      type: 'tap',
      x: resetBtn.presentationRect.x + resetBtn.presentationRect.width / 2,
      y: resetBtn.presentationRect.y + resetBtn.presentationRect.height / 2,
    });
    for (let i = 0; i < 3; i++) {
      loop.step();
      commitCurrent();
    }
    expect(app.state.count).toBe(0);

    // Serialize & deserialize .oprec JSONL
    const jsonl = recorder.toJSONL();
    const stats = recorder.getStats();
    expect(stats.byteSize).toBeGreaterThan(500);
    expect(stats.byteSize).toBeLessThan(128 * 1024); // Compact (tens of KB, zero pixels)
    expect(jsonl.includes('data:image/')).toBe(false);

    const resumer = GoLiveResumer.fromJSONL(jsonl);
    expect(resumer.getTimeline().length).toBe(stats.commitCount);

    // Scrub to checkpoint before Reset
    const scrubbed = resumer.scrubToTimestamp(checkpointTimestamp);
    expect(scrubbed.frameNumber).toBe(checkpointFrame);
    expect(scrubbed.sceneHash).toBe(checkpointHash);
    expect(findByTestId(scrubbed.scene, 'counter-value')?.text).toBe('Count: 1');
    expect(findByTestId(scrubbed.scene, 'task-text-0')?.text).toBe('Resume Test Task');

    // Go-Live Resume at checkpointTimestamp (before Reset!)
    const live = resumer.goLiveAt({
      timestampMs: checkpointTimestamp,
      createSession: () => {
        const freshApp = createCounterApp();
        const freshLoop = new FrameLoop({
          renderRoot: freshApp.render,
          profile: 'iphone-17-pro',
        });
        return { app: freshApp, loop: freshLoop };
      },
    });

    expect(live.finalFrameNumber).toBe(checkpointFrame);
    expect(live.sceneHash).toBe(checkpointHash);
    expect(live.app.state.count).toBe(1);
    expect(live.app.state.tasks[0]).toBe('Resume Test Task');
    expect(live.networkCache.get('/api/tasks')?.[0]?.status).toBe(200);

    // Prove the resumed session is genuinely LIVE by executing a new user tap on it
    const liveQA = new QARunner(live.loop);
    liveQA.tap('btn-inc');
    liveQA.advanceFrames(4);
    expect(live.app.state.count).toBe(2);
    liveQA.assertText('counter-value', 'Count: 2');
    expect(afterAddFrame.frameNumber).toBeLessThan(checkpointFrame);
  });
});

describe('.oprec replay determinism and bounded buffers', () => {
  const recordVariableSession = (recorder: SceneRecorder) => {
    const app = createCounterApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const commit = () =>
      recorder.recordCommit({
        frameNumber: loop.frameNumber,
        displayTimestampMs: loop.displayTimestampMs,
        sceneHash: loop.computeSceneHash(),
        scene: loop.scene,
        springStates: loop.springs,
      });
    commit();
    const dts = [7, 23.5, 11, 31, 9, 16.667, 40, 5, 13, 27];
    const inc = mustFindByTestId(loop.scene, 'btn-inc');
    dts.forEach((dt, i) => {
      if (i === 0 || i === 4) {
        const event = {
          type: 'tap' as const,
          x: inc.presentationRect.x + inc.presentationRect.width / 2,
          y: inc.presentationRect.y + inc.presentationRect.height / 2,
          timestampMs: loop.displayTimestampMs + dt / 3,
        };
        loop.enqueueInput(event);
        const frame = loop.step(dt);
        recorder.recordInput(event, frame.frameNumber, frame.displayTimestampMs);
      } else {
        loop.step(dt);
      }
      commit();
    });
    return { app, loop };
  };

  test('Go-Live replays recorded per-frame dt and exact input timestamps', () => {
    const recorder = new SceneRecorder({ appName: 'counter-app' });
    const { app, loop } = recordVariableSession(recorder);
    const resumer = GoLiveResumer.fromJSONL(recorder.toJSONL());
    const live = resumer.goLiveAt({
      createSession: () => {
        const freshApp = createCounterApp();
        return { app: freshApp, loop: new FrameLoop({ renderRoot: freshApp.render, profile: 'iphone-17-pro' }) };
      },
    });
    expect(live.finalFrameNumber).toBe(loop.frameNumber);
    expect(live.loop.displayTimestampMs).toBe(loop.displayTimestampMs);
    expect(live.app.state.count).toBe(app.state.count);
    expect(live.sceneHash).toBe(loop.computeSceneHash());
  });

  test('evicts oldest keyframe groups past maxCommits and tracks byteSize incrementally', () => {
    const recorder = new SceneRecorder({ keyframeInterval: 4, maxCommits: 10, maxNetworkEntries: 2 });
    for (let i = 1; i <= 25; i++) {
      recorder.recordCommit({
        frameNumber: i,
        displayTimestampMs: i * 16,
        sceneHash: String(i),
        scene: { type: 'View', children: [{ type: 'Text', text: `frame ${i}`, children: [] }] },
      });
      recorder.recordNetworkResponse({ url: `/api/${i}`, status: 200, body: i, timestampMs: i * 16 });
    }
    const stats = recorder.getStats();
    expect(stats.commitCount).toBeLessThanOrEqual(10);
    expect(stats.networkCount).toBe(2);
    expect(stats.evictedCount).toBeGreaterThan(0);
    expect(stats.byteSize).toBe(Buffer.byteLength(recorder.toJSONL(), 'utf8'));

    const resumer = GoLiveResumer.fromJSONL(recorder.toJSONL());
    const timeline = resumer.getTimeline();
    expect(timeline[0].isKeyframe).toBe(true);
    expect(timeline[timeline.length - 1].frameNumber).toBe(25);
    expect(resumer.scrubToIndex(0).scene?.children[0].text).toBe(`frame ${timeline[0].frameNumber}`);
    expect(resumer.scrubToFrame(25).scene?.children[0].text).toBe('frame 25');
  });

  test('GoLiveResumer cached scrub cursor matches keyframe replay across forward, backward, random jumps, and caller mutations', () => {
    const recorder = new SceneRecorder({ keyframeInterval: 5 });
    const expectedScenes = [];
    for (let i = 0; i < 18; i++) {
      const scene = {
        type: 'View',
        testID: 'root',
        style: { backgroundColor: i % 2 === 0 ? '#111111' : '#222222', padding: 8 },
        modelRect: { x: 0, y: 0, width: 300, height: 600 },
        children: [
          {
            type: 'Text',
            testID: 'title',
            text: `frame-${i}`,
            style: { color: '#ffffff', fontSize: 14 + (i % 3) },
            children: [],
          },
          {
            type: 'View',
            testID: 'static-node',
            text: 'unchanged',
            style: { opacity: 1 },
            children: [],
          },
          ...(i % 3 === 0
            ? [{ type: 'Text', testID: `extra-${i}`, text: `extra-${i}`, children: [] }]
            : []),
        ],
      };
      expectedScenes.push(stripSceneCallbacks(scene));
      recorder.recordCommit({
        frameNumber: i + 1,
        displayTimestampMs: i * 16,
        sceneHash: `hash-${i}`,
        scene,
      });
    }

    const resumer = GoLiveResumer.fromJSONL(recorder.toJSONL());

    // 1. Sequential forward pass across multiple keyframe groups
    for (let i = 0; i < expectedScenes.length; i++) {
      const res = resumer.scrubToIndex(i);
      expect(res.commitIndex).toBe(i);
      expect(res.scene).toEqual(expectedScenes[i]);
    }

    // 2. Repeated same-index, backward scrubs, and random jumps across keyframe boundaries
    const jumpOrder = [17, 17, 12, 0, 4, 5, 9, 10, 14, 3, 15, 7, 1, 16, 6, 6, 2, 11];
    for (const idx of jumpOrder) {
      expect(resumer.scrubToIndex(idx).scene).toEqual(expectedScenes[idx]);
    }

    // 3. Caller mutation of returned scene MUST NOT corrupt cached cursor for subsequent scrubs
    const at6 = resumer.scrubToIndex(6);
    expect(at6.scene).toEqual(expectedScenes[6]);
    at6.scene!.text = 'MUTATED_ROOT';
    at6.scene!.style!.backgroundColor = '#ff00ff';
    at6.scene!.modelRect!.width = 9999;
    at6.scene!.children[0].text = 'MUTATED_TITLE';
    at6.scene!.children[1].text = 'MUTATED_STATIC';
    at6.scene!.children[1].style!.opacity = 0;
    at6.scene!.children.push({ type: 'View', testID: 'injected', children: [] });

    // Re-scrubbing same index and advancing sequentially to index 7 must be completely uncorrupted
    expect(resumer.scrubToIndex(6).scene).toEqual(expectedScenes[6]);
    expect(resumer.scrubToIndex(7).scene).toEqual(expectedScenes[7]);
    expect(resumer.scrubToIndex(8).scene).toEqual(expectedScenes[8]);

    // 4. Corrupt / missing initial keyframe edge cases:
    // (a) Child-only diff before first keyframe -> null until keyframe arrives
    const childOnlyRec = new SceneRecorder({ keyframeInterval: 3 });
    for (let i = 0; i < 5; i++) {
      childOnlyRec.recordCommit({
        frameNumber: i + 1,
        displayTimestampMs: i * 16,
        sceneHash: `co-${i}`,
        scene: {
          type: 'View',
          testID: 'root',
          children: [{ type: 'Text', testID: 'label', text: `v${i}`, children: [] }],
        },
      });
    }
    const rawChildOnly = childOnlyRec.toRecording();
    const corruptChildOnly = {
      ...rawChildOnly,
      commits: rawChildOnly.commits.slice(1), // commits 1, 2 (child-only diffs), 3 (keyframe), 4 (diff)
    };
    const corruptResumer = new GoLiveResumer(corruptChildOnly);
    expect(corruptResumer.scrubToIndex(0).scene).toBeNull();
    expect(corruptResumer.scrubToIndex(1).scene).toBeNull();
    expect(corruptResumer.scrubToIndex(2).scene?.children[0].text).toBe('v3');
    expect(corruptResumer.scrubToIndex(3).scene?.children[0].text).toBe('v4');
    // Re-scrub backward into the pre-keyframe region still returns null cleanly
    expect(corruptResumer.scrubToIndex(1).scene).toBeNull();
    expect(corruptResumer.scrubToIndex(3).scene?.children[0].text).toBe('v4');

    // (b) Root-upserting diff before first keyframe -> matches fresh replay from commit 0
    const rawRecording = recorder.toRecording();
    const corruptRootUpsert = {
      ...rawRecording,
      commits: rawRecording.commits.slice(1, 7),
    };
    const corruptRootResumer = new GoLiveResumer(corruptRootUpsert);
    for (let i = 0; i < corruptRootUpsert.commits.length; i++) {
      const fresh = new GoLiveResumer(corruptRootUpsert);
      expect(corruptRootResumer.scrubToIndex(i).scene).toEqual(fresh.scrubToIndex(i).scene);
    }
    expect(corruptRootResumer.scrubToIndex(4).scene).toEqual(expectedScenes[5]);
    expect(corruptRootResumer.scrubToIndex(5).scene).toEqual(expectedScenes[6]);
  });
});
