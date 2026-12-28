import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildAccessibilityTree,
  computeLayout,
  hitTest,
  type SceneNodeInput,
} from '../../core/src/scene.ts';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');

describe('CALayer style.hidden handling in scene & browser compositor', () => {
  it('excludes style.hidden nodes and their subtrees from accessibilityTree and hitTest', () => {
    const input: SceneNodeInput = {
      type: 'View',
      testID: 'root',
      style: { width: 400, height: 200 },
      children: [
        {
          type: 'Text',
          testID: 'inline-title',
          text: 'Landmarks',
          style: { position: 'absolute', left: 140, top: 16, width: 120, height: 24, hidden: true },
        },
        {
          type: 'Text',
          testID: 'large-title',
          text: 'Landmarks',
          style: { position: 'absolute', left: 16, top: 64, width: 200, height: 40 },
        },
        {
          type: 'Button',
          testID: 'hidden-btn',
          style: { position: 'absolute', left: 20, top: 120, width: 100, height: 44, hidden: true },
          children: [{ type: 'Text', text: 'Hidden' }],
        },
      ],
    };

    const laidOut = computeLayout(input, { x: 0, y: 0, width: 400, height: 200 });
    const a11y = buildAccessibilityTree(laidOut);
    expect(a11y).not.toBeNull();
    const labels: string[] = [];
    const walk = (n: NonNullable<typeof a11y>) => {
      if (n.label) labels.push(n.label);
      for (const ch of n.children) walk(ch);
    };
    walk(a11y!);
    expect(labels).toEqual(['Landmarks']);

    expect(hitTest(laidOut, 50, 140, true)).toBeNull();
    expect(hitTest(laidOut, 180, 24, false)?.testID).toBe('root');
  });

  it('guards collectSceneLayerRecords, paintNodeSkia, and paintNode2D against style.hidden === true', () => {
    const src = fs.readFileSync(WORKER_PATH, 'utf8');
    expect(src).toMatch(/function paintNodeSkia\([^)]*\)\s*\{\s*if \(!node \|\| \(node\.style && node\.style\.hidden === true\)\) return;/);
    expect(src).toMatch(/function paintNode2D\([^)]*\)\s*\{\s*if \(!node \|\| !ctx \|\| \(node\.style && node\.style\.hidden === true\)\) return;/);
    expect(src).toMatch(/function walk\(node, isRoot, parentKey, path, ancestorMatrix, ancestorClip\)\s*\{\s*if \(!node \|\| \(node\.style && node\.style\.hidden === true\)\) return;/);
  });
});
