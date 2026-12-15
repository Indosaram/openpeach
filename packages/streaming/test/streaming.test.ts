import { describe, expect, test } from 'bun:test';
import { FrameLoop, QARunner, buildAccessibilityTree, findByTestId } from '../../core/src/index.js';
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
    const incBtn = findByTestId(loop.scene, 'btn-inc');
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

    // Extreme network jitter should cap targetDelayMs at 50ms
    const highJitter = new PlayoutBuffer({ windowSize: 10, maxBufferMs: 50 });
    for (const t of [30, 35, 40, 80, 95, 110]) {
      highJitter.recordTransit(t);
    }
    expect(highJitter.computeMetrics().targetDelayMs).toBe(50);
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
    const incBtn = findByTestId(loop.scene, 'btn-inc');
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
    const addBtn = findByTestId(loop.scene, 'btn-add-task');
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
    const resetBtn = findByTestId(loop.scene, 'btn-reset');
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
