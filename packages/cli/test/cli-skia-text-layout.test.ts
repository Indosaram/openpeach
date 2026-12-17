import { afterEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import {
  FrameLoop,
  buildAccessibilityTree,
  installSkiaTextMeasurer,
  setTextMeasurer,
  type AccessibilityNode,
} from '../../core/src/index.ts';
import { createCounterApp } from '../../../examples/counter-app/app.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

function layoutCounterAppTree(): AccessibilityNode {
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
  const tree = buildAccessibilityTree(loop.scene);
  if (!tree) throw new Error('counter app produced an empty accessibility tree');
  return tree;
}

function collectTextBounds(node: AccessibilityNode, out: Record<string, AccessibilityNode['bounds']> = {}) {
  if (node.type === 'Text' && node.testID) out[node.testID] = node.bounds;
  for (const child of node.children) collectTextBounds(child, out);
  return out;
}

afterEach(() => {
  setTextMeasurer(null);
});

describe('openpeach CLI live sessions lay out text with the Skia measurer', () => {
  test('`openpeach inspect --target demo` text bounds equal Skia paragraph layout, not the 0.56em estimate', async () => {
    const proc = Bun.spawn({
      cmd: [process.execPath, CLI_ENTRY, 'inspect', '--target', 'demo', '--device', 'iphone-17-pro'],
      cwd: REPO_ROOT,
      // Same font policy (OPENPEACH_USE_SYSTEM_FONTS etc.) as the in-process Skia layout below.
      env: { ...process.env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(stderr).not.toContain('Error');
    expect(exitCode).toBe(0);
    const cliText = collectTextBounds(JSON.parse(stdout) as AccessibilityNode);

    setTextMeasurer(null);
    const heuristicText = collectTextBounds(layoutCounterAppTree());
    await installSkiaTextMeasurer();
    const skiaText = collectTextBounds(layoutCounterAppTree());

    expect(Object.keys(cliText).length).toBeGreaterThan(3);
    expect(cliText).toEqual(skiaText);
    expect(cliText).not.toEqual(heuristicText);
  });
});
