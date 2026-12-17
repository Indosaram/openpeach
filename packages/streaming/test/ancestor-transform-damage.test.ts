import { describe, expect, test } from 'bun:test';
import { encodeSceneDiff, type Rect } from '../src/index.ts';

const meta = { seq: 2, frameNumber: 2, displayTimestampMs: 16, sceneHash: '' };

function covers(rects: Rect[], r: Rect): boolean {
  return rects.some(
    (d) => d.x <= r.x && d.y <= r.y && d.x + d.width >= r.x + r.width && d.y + d.height >= r.y + r.height
  );
}

// A parent whose child sits outside the parent's own rect, so the parent's damage cannot cover it.
function scene(parentTransform: Record<string, number>) {
  return {
    type: 'View',
    children: [
      {
        type: 'View',
        testID: 'parent',
        presentationRect: { x: 0, y: 0, width: 200, height: 200 },
        presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1, ...parentTransform },
        children: [
          {
            type: 'View',
            testID: 'child',
            presentationRect: { x: 300, y: 0, width: 20, height: 20 },
            presentationTransform: { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
            children: [],
          },
        ],
      },
    ],
  };
}

describe('scene diff damage rects include ancestor transforms', () => {
  test('a parent translate damages the child at its old and new on-screen positions', () => {
    const diff = encodeSceneDiff(scene({}), scene({ translateY: 300 }), meta);
    expect(covers(diff.damageRects, { x: 300, y: 0, width: 20, height: 20 })).toBe(true);
    expect(covers(diff.damageRects, { x: 300, y: 300, width: 20, height: 20 })).toBe(true);
    // The child's own record did not change, so it is repainted without being re-sent.
    expect(diff.patches.map((p) => p.path)).toEqual(['0.~parent']);
  });

  test('a parent scale damages the child where the scale presents it', () => {
    const diff = encodeSceneDiff(scene({}), scene({ scale: 0.5 }), meta);
    // Scaled 0.5 about the parent's center (100,100): x 100 + (300 - 100) * 0.5, y 100 + (0 - 100) * 0.5
    expect(covers(diff.damageRects, { x: 200, y: 50, width: 10, height: 10 })).toBe(true);
    expect(covers(diff.damageRects, { x: 300, y: 0, width: 20, height: 20 })).toBe(true);
  });
});
