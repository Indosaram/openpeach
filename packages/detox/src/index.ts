/**
 * OpenPeach Detox-Compatible Driver
 *
 * Provides a drop-in Detox API surface (`by.id`, `by.text`, `element(matcher)`,
 * `expect(element(matcher))`) backed by OpenPeach's deterministic `QARunner`
 * and `FrameLoop`.
 */

import { getVisualRectInScene } from '../../core/src/scene.ts';

export interface SceneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneTransform {
  translateX?: number;
  translateY?: number;
  scale?: number;
  opacity?: number;
}

export interface SceneNode {
  type: string;
  testID?: string;
  text?: string;
  accessibilityLabel?: string;
  placeholder?: string;
  presentationRect?: SceneRect;
  modelRect?: SceneRect;
  presentationTransform?: SceneTransform;
  children?: SceneNode[];
}

export interface DetoxTraceEntry {
  action: 'tap' | 'typeText' | 'scroll';
  target: string;
  value?: string;
  deltaY?: number;
  frame: number;
  hash: string;
}

export interface QARunnerLike {
  loop: {
    scene: SceneNode | null;
    enqueueInput(event: Record<string, unknown>): void;
    step(dtMs?: number): { frameNumber: number; sceneHash: string; scene: SceneNode };
  };
  trace: DetoxTraceEntry[];
  tap(testIDOrPoint: string | { x: number; y: number }): unknown;
  typeText(testID: string, value: string): unknown;
  scroll(testID: string, deltaY: number): unknown;
  advanceFrames?(count?: number): unknown;
}

export type DetoxMatcher =
  | { kind: 'id'; value: string }
  | { kind: 'text'; value: string };

export interface DetoxElement {
  readonly matcher: DetoxMatcher;
  tap(): Promise<void>;
  typeText(text: string): Promise<void>;
  scroll(deltaY: number): Promise<void>;
}

export interface DetoxExpectation {
  toBeVisible(): Promise<void>;
  toHaveText(expected: string): Promise<void>;
  readonly not: {
    toBeVisible(): Promise<void>;
    toHaveText(expected: string): Promise<void>;
  };
}

export interface DetoxDriver {
  by: {
    id(testID: string): DetoxMatcher;
    text(label: string): DetoxMatcher;
  };
  element(matcher: DetoxMatcher): DetoxElement;
  expect(target: DetoxElement): DetoxExpectation;
}

function describeMatcher(matcher: DetoxMatcher): string {
  return matcher.kind === 'id'
    ? `by.id("${matcher.value}")`
    : `by.text("${matcher.value}")`;
}

function getNodeText(node: SceneNode): string | undefined {
  if (typeof node.text === 'string') return node.text;
  if (typeof node.accessibilityLabel === 'string') return node.accessibilityLabel;
  for (const child of node.children ?? []) {
    if (child.type === 'Text' && typeof child.text === 'string') {
      return child.text;
    }
  }
  return undefined;
}

function findMatchingNode(root: SceneNode | null, matcher: DetoxMatcher): SceneNode | null {
  if (!root) return null;

  if (matcher.kind === 'id') {
    if (root.testID === matcher.value) return root;
  } else {
    if (root.text === matcher.value || root.accessibilityLabel === matcher.value) {
      return root;
    }
  }

  for (const child of root.children ?? []) {
    const found = findMatchingNode(child, matcher);
    if (found) return found;
  }
  return null;
}

function getCenterPoint(root: SceneNode | null, node: SceneNode): { x: number; y: number } {
  if (!node.presentationRect && !node.modelRect) {
    throw new Error('DetoxDriver: matched node has no layout rect');
  }
  // On-screen center: the node's rect under its own and its ancestors' transforms
  const rect = getVisualRectInScene(root, node)!;
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

function isNodeVisible(node: SceneNode | null): boolean {
  if (!node) return false;
  const opacity = node.presentationTransform?.opacity ?? 1;
  if (opacity <= 0.01) return false;
  const rect = node.presentationRect ?? node.modelRect;
  if (!rect) return true;
  return rect.width > 0 && rect.height > 0;
}

/**
 * Creates a Detox-compatible test driver backed by an OpenPeach `QARunner`.
 */
export function createDetoxDriver(qaRunner: QARunnerLike): DetoxDriver {
  if (!qaRunner || !qaRunner.loop) {
    throw new TypeError('createDetoxDriver: a valid QARunner instance is required');
  }

  const by: DetoxDriver['by'] = {
    id(testID: string): DetoxMatcher {
      return { kind: 'id', value: testID };
    },
    text(label: string): DetoxMatcher {
      return { kind: 'text', value: label };
    },
  };

  function resolveOrThrow(matcher: DetoxMatcher, action: string): SceneNode {
    const node = findMatchingNode(qaRunner.loop.scene, matcher);
    if (!node) {
      throw new Error(`Detox.${action}: element matching ${describeMatcher(matcher)} not found`);
    }
    return node;
  }

  function element(matcher: DetoxMatcher): DetoxElement {
    return {
      matcher,

      async tap(): Promise<void> {
        const node = resolveOrThrow(matcher, 'tap');
        if (node.testID) {
          qaRunner.tap(node.testID);
        } else {
          qaRunner.tap(getCenterPoint(qaRunner.loop.scene, node));
        }
      },

      async typeText(text: string): Promise<void> {
        const node = resolveOrThrow(matcher, 'typeText');
        if (node.testID) {
          qaRunner.typeText(node.testID, text);
        } else {
          // Focus by tapping center, then dispatch text input on the FrameLoop
          const pt = getCenterPoint(qaRunner.loop.scene, node);
          qaRunner.tap(pt);
          qaRunner.loop.enqueueInput({ type: 'text', value: text });
          const frame = qaRunner.loop.step();
          qaRunner.trace.push({
            action: 'typeText',
            target: describeMatcher(matcher),
            value: text,
            frame: frame.frameNumber,
            hash: frame.sceneHash,
          });
        }
      },

      async scroll(deltaY: number): Promise<void> {
        const node = resolveOrThrow(matcher, 'scroll');
        if (node.testID) {
          qaRunner.scroll(node.testID, deltaY);
        } else {
          const pt = getCenterPoint(qaRunner.loop.scene, node);
          qaRunner.loop.enqueueInput({ type: 'scroll', x: pt.x, y: pt.y, deltaY });
          const frame = qaRunner.loop.step();
          qaRunner.trace.push({
            action: 'scroll',
            target: describeMatcher(matcher),
            deltaY,
            frame: frame.frameNumber,
            hash: frame.sceneHash,
          });
        }
      },
    };
  }

  function expect(target: DetoxElement): DetoxExpectation {
    const { matcher } = target;

    return {
      async toBeVisible(): Promise<void> {
        const node = findMatchingNode(qaRunner.loop.scene, matcher);
        if (!isNodeVisible(node)) {
          throw new Error(
            `Detox assertion failed: expected ${describeMatcher(matcher)} to be visible`
          );
        }
      },

      async toHaveText(expected: string): Promise<void> {
        const node = resolveOrThrow(matcher, 'expect.toHaveText');
        if (!isNodeVisible(node)) {
          throw new Error(
            `Detox assertion failed: expected ${describeMatcher(matcher)} to be visible with text "${expected}"`
          );
        }
        const actual = getNodeText(node);
        if (actual !== expected) {
          throw new Error(
            `Detox assertion failed for ${describeMatcher(matcher)}: expected text "${expected}", got "${actual}"`
          );
        }
      },

      not: {
        async toBeVisible(): Promise<void> {
          const node = findMatchingNode(qaRunner.loop.scene, matcher);
          if (isNodeVisible(node)) {
            throw new Error(
              `Detox assertion failed: expected ${describeMatcher(matcher)} not to be visible`
            );
          }
        },

        async toHaveText(expected: string): Promise<void> {
          const node = resolveOrThrow(matcher, 'expect.not.toHaveText');
          const actual = getNodeText(node);
          if (actual === expected) {
            throw new Error(
              `Detox assertion failed for ${describeMatcher(matcher)}: expected text not to equal "${expected}"`
            );
          }
        },
      },
    };
  }

  return { by, element, expect };
}
