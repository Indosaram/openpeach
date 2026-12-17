/**
 * OpenPeach Headless QA Automation Runner
 *
 * Drives the deterministic FrameLoop using testIDs or screen coordinates,
 * records replayable interaction scripts, and verifies accessibility assertions.
 */

import { FrameLoop, type FrameSnapshot } from './frameloop.ts';
import {
  buildAccessibilityTree,
  findByTestId,
  getVisualRectInScene,
  type AccessibilityNode,
  type LayoutNode,
} from './scene.ts';

export interface QATraceEntry {
  action: 'tap' | 'typeText' | 'scroll';
  target: string;
  value?: string;
  deltaY?: number;
  frame: number;
  hash: string;
}

export interface Point {
  x: number;
  y: number;
}

export class QARunner {
  loop: FrameLoop;
  trace: QATraceEntry[] = [];

  constructor(frameLoop: FrameLoop) {
    this.loop = frameLoop;
  }

  tap(testIDOrPoint: string | Point): FrameSnapshot {
    let x: number;
    let y: number;
    let targetLabel: string;

    if (typeof testIDOrPoint === 'string') {
      const node = findByTestId(this.loop.scene, testIDOrPoint);
      if (!node) {
        throw new Error(`QARunner.tap: element with testID="${testIDOrPoint}" not found`);
      }
      // Tap the on-screen center: the node's rect under its own and its ancestors' transforms
      const r = getVisualRectInScene(this.loop.scene, node)!;
      x = r.x + r.width / 2;
      y = r.y + r.height / 2;
      targetLabel = testIDOrPoint;
    } else {
      x = testIDOrPoint.x;
      y = testIDOrPoint.y;
      targetLabel = `(${x},${y})`;
    }

    this.loop.enqueueInput({ type: 'tap', x, y });
    const frame = this.loop.step();
    this.trace.push({
      action: 'tap',
      target: targetLabel,
      frame: frame.frameNumber,
      hash: frame.sceneHash,
    });
    return frame;
  }

  typeText(testID: string, value: string): FrameSnapshot {
    const node = findByTestId(this.loop.scene, testID);
    if (!node) {
      throw new Error(`QARunner.typeText: element with testID="${testID}" not found`);
    }
    this.loop.enqueueInput({ type: 'text', testID, value });
    const frame = this.loop.step();
    this.trace.push({
      action: 'typeText',
      target: testID,
      value,
      frame: frame.frameNumber,
      hash: frame.sceneHash,
    });
    return frame;
  }

  scroll(testID: string, deltaY: number): FrameSnapshot {
    this.loop.enqueueInput({ type: 'scroll', testID, deltaY });
    const frame = this.loop.step();
    this.trace.push({
      action: 'scroll',
      target: testID,
      deltaY,
      frame: frame.frameNumber,
      hash: frame.sceneHash,
    });
    return frame;
  }

  advanceFrames(count = 10): FrameSnapshot | undefined {
    let last: FrameSnapshot | undefined;
    for (let i = 0; i < count; i++) {
      last = this.loop.step();
    }
    return last;
  }

  assertVisible(testID: string): LayoutNode {
    const node = findByTestId(this.loop.scene, testID);
    if (!node) {
      throw new Error(`Assertion failed: testID="${testID}" is not in the scene tree`);
    }
    if ((node.presentationTransform?.opacity ?? 1) <= 0.01) {
      throw new Error(`Assertion failed: testID="${testID}" has opacity 0`);
    }
    return node;
  }

  assertText(testID: string, expected: string): LayoutNode {
    const node = this.assertVisible(testID);
    if (node.text !== expected) {
      throw new Error(
        `Assertion failed for testID="${testID}": expected "${expected}", got "${node.text}"`
      );
    }
    return node;
  }

  inspectTree(): AccessibilityNode | null {
    return buildAccessibilityTree(this.loop.scene);
  }
}
