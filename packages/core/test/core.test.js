import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLayout,
  hitTest,
  stepSpring,
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
} from '../src/index.js';
import { createCounterApp, runDefaultQAFlow } from '../../../examples/counter-app/app.js';

test('spring physics converges deterministically to target', () => {
  let state = { value: 0, velocity: 0, settled: false };
  for (let i = 0; i < 120; i++) {
    state = stepSpring(state, 100, 1 / 60);
  }
  assert.equal(state.value, 100);
  assert.equal(state.settled, true);
});

test('presentation-layer hitTest respects animated transform offset', () => {
  let pressed = false;
  const tree = computeLayout({
    type: 'View',
    style: { width: 300, height: 300 },
    children: [
      {
        type: 'Button',
        testID: 'moving-btn',
        style: { width: 100, height: 40, translateY: 80 },
        onPress: () => {
          pressed = true;
        },
        children: [],
      },
    ],
  });

  // Model rect is at y=0..40, but presentation transform moves it to y=80..120
  assert.equal(hitTest(tree, 50, 20), null);
  const hit = hitTest(tree, 50, 100);
  assert.equal(hit?.testID, 'moving-btn');
  hit.onPress();
  assert.equal(pressed, true);
});

test('deterministic QA replay produces identical scene hashes across runs', () => {
  const runOnce = () => {
    const app = createCounterApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const trace = runDefaultQAFlow(qa);
    return {
      hashes: trace.map((t) => t.hash),
      finalHash: loop.computeSceneHash(),
      a11y: buildAccessibilityTree(loop.scene),
    };
  };

  const first = runOnce();
  const second = runOnce();

  assert.deepEqual(first.hashes, second.hashes);
  assert.equal(first.finalHash, second.finalHash);
  assert.equal(first.a11y.testID, 'app-root');
});
