/**
 * OpenPeach Headless QA Automation Runner
 *
 * Drives the deterministic FrameLoop using testIDs or screen coordinates,
 * records replayable interaction scripts, and verifies accessibility assertions.
 */

import { buildAccessibilityTree, findByTestId } from './scene.js';

export class QARunner {
  constructor(frameLoop) {
    this.loop = frameLoop;
    this.trace = [];
  }

  tap(testIDOrPoint) {
    let x;
    let y;
    let targetLabel;

    if (typeof testIDOrPoint === 'string') {
      const node = findByTestId(this.loop.scene, testIDOrPoint);
      if (!node) {
        throw new Error(`QARunner.tap: element with testID="${testIDOrPoint}" not found`);
      }
      const r = node.presentationRect;
      const tx = node.presentationTransform?.translateX ?? 0;
      const ty = node.presentationTransform?.translateY ?? 0;
      x = r.x + tx + r.width / 2;
      y = r.y + ty + r.height / 2;
      targetLabel = testIDOrPoint;
    } else {
      x = testIDOrPoint.x;
      y = testIDOrPoint.y;
      targetLabel = `(${x},${y})`;
    }

    this.loop.enqueueInput({ type: 'tap', x, y });
    const frame = this.loop.step();
    this.trace.push({ action: 'tap', target: targetLabel, frame: frame.frameNumber, hash: frame.sceneHash });
    return frame;
  }

  typeText(testID, value) {
    const node = findByTestId(this.loop.scene, testID);
    if (!node) {
      throw new Error(`QARunner.typeText: element with testID="${testID}" not found`);
    }
    this.loop.enqueueInput({ type: 'text', testID, value });
    const frame = this.loop.step();
    this.trace.push({ action: 'typeText', target: testID, value, frame: frame.frameNumber, hash: frame.sceneHash });
    return frame;
  }

  scroll(testID, deltaY) {
    this.loop.enqueueInput({ type: 'scroll', testID, deltaY });
    const frame = this.loop.step();
    this.trace.push({ action: 'scroll', target: testID, deltaY, frame: frame.frameNumber, hash: frame.sceneHash });
    return frame;
  }

  advanceFrames(count = 10) {
    let last;
    for (let i = 0; i < count; i++) {
      last = this.loop.step();
    }
    return last;
  }

  assertVisible(testID) {
    const node = findByTestId(this.loop.scene, testID);
    if (!node) {
      throw new Error(`Assertion failed: testID="${testID}" is not in the scene tree`);
    }
    if ((node.presentationTransform?.opacity ?? 1) <= 0.01) {
      throw new Error(`Assertion failed: testID="${testID}" has opacity 0`);
    }
    return node;
  }

  assertText(testID, expected) {
    const node = this.assertVisible(testID);
    if (node.text !== expected) {
      throw new Error(
        `Assertion failed for testID="${testID}": expected "${expected}", got "${node.text}"`
      );
    }
    return node;
  }

  inspectTree() {
    return buildAccessibilityTree(this.loop.scene);
  }
}
