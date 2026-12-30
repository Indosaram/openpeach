import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { evictDirWatchersTree } from '../src/hmr-watcher.ts';

interface FakeWatcher {
  closed: boolean;
  closeCount: number;
  close: () => void;
}

function makeFakeWatcher(onClose?: () => void): FakeWatcher {
  const w: FakeWatcher = {
    closed: false,
    closeCount: 0,
    close() {
      w.closed = true;
      w.closeCount += 1;
      onClose?.();
    },
  };
  return w;
}

describe('evictDirWatchersTree — O(1) ENOENT guard', () => {
  test('deleting a regular or temp file never evicts any watched dir and never iterates dirWatchers', () => {
    let iteratorCalls = 0;
    class TrackedMap<K, V> extends Map<K, V> {
      override [Symbol.iterator](): MapIterator<[K, V]> {
        iteratorCalls += 1;
        return super[Symbol.iterator]();
      }
      override entries(): MapIterator<[K, V]> {
        iteratorCalls += 1;
        return super.entries();
      }
    }

    const dirWatchers = new TrackedMap<string, { watcher: FakeWatcher; ino: number }>();
    const root = path.resolve('/tmp/fake-project');
    const dirs = [
      root,
      path.join(root, 'src'),
      path.join(root, 'src', 'components'),
      path.join(root, 'src', 'screens'),
    ];
    for (let i = 0; i < dirs.length; i++) {
      dirWatchers.set(dirs[i]!, { watcher: makeFakeWatcher(), ino: i + 1 });
    }

    const tempFiles = [
      path.join(root, 'src', 'App.tsx.swp'),
      path.join(root, 'src', '.App.tsx.tmp'),
      path.join(root, 'src', 'components', 'Button.tsx~'),
      path.join(root, 'src', 'screens', 'Home.tsx.atomic-12345'),
    ];

    for (const filePath of tempFiles) {
      const evicted = evictDirWatchersTree(dirWatchers, filePath);
      expect(evicted).toBe(0);
    }

    expect(iteratorCalls).toBe(0);
    expect(dirWatchers.size).toBe(dirs.length);
    for (const { watcher } of dirWatchers.values()) {
      expect(watcher.closed).toBe(false);
    }
  });

  test('deleting a watched directory closes and evicts it and all nested descendants, preserving siblings', () => {
    const dirWatchers = new Map<string, { watcher: FakeWatcher; ino: number }>();
    const root = path.resolve('/tmp/fake-project');
    const target = path.join(root, 'src', 'feature');
    const childA = path.join(target, 'components');
    const grandChild = path.join(childA, 'buttons');
    const siblingWithSharedPrefix = path.join(root, 'src', 'feature-v2');
    const otherSibling = path.join(root, 'src', 'utils');

    const watchers = new Map<string, FakeWatcher>();
    const allDirs = [root, path.join(root, 'src'), target, childA, grandChild, siblingWithSharedPrefix, otherSibling];
    for (let i = 0; i < allDirs.length; i++) {
      const w = makeFakeWatcher();
      watchers.set(allDirs[i]!, w);
      dirWatchers.set(allDirs[i]!, { watcher: w, ino: i + 1 });
    }

    const evicted = evictDirWatchersTree(dirWatchers, target);
    expect(evicted).toBe(3);

    // Target and nested descendants must be evicted and closed
    for (const evictedDir of [target, childA, grandChild]) {
      expect(dirWatchers.has(evictedDir)).toBe(false);
      expect(watchers.get(evictedDir)!.closed).toBe(true);
      expect(watchers.get(evictedDir)!.closeCount).toBe(1);
    }

    // Root, parent, and siblings (including shared prefix) must remain intact
    for (const keptDir of [root, path.join(root, 'src'), siblingWithSharedPrefix, otherSibling]) {
      expect(dirWatchers.has(keptDir)).toBe(true);
      expect(watchers.get(keptDir)!.closed).toBe(false);
    }
  });

  test('tolerates close() throwing or re-entering evictDirWatchersTree without recursion', () => {
    const dirWatchers = new Map<string, { watcher: FakeWatcher; ino: number }>();
    const root = path.resolve('/tmp/fake-project');
    const target = path.join(root, 'dir');
    const child = path.join(target, 'nested');

    const targetWatcher = makeFakeWatcher(() => {
      // Simulate synchronous error listener re-entering eviction during close()
      evictDirWatchersTree(dirWatchers, target);
      throw new Error('close failed');
    });
    const childWatcher = makeFakeWatcher();

    dirWatchers.set(root, { watcher: makeFakeWatcher(), ino: 1 });
    dirWatchers.set(target, { watcher: targetWatcher, ino: 2 });
    dirWatchers.set(child, { watcher: childWatcher, ino: 3 });

    const evicted = evictDirWatchersTree(dirWatchers, target);
    expect(evicted).toBe(2);
    expect(dirWatchers.size).toBe(1);
    expect(dirWatchers.has(root)).toBe(true);
    expect(targetWatcher.closeCount).toBe(1);
    expect(childWatcher.closeCount).toBe(1);
  });

  test('bad condition: 1,000 watched dirs x 1,000 temp-file ENOENT events stays O(1) and fast', () => {
    const dirWatchers = new Map<string, { watcher: FakeWatcher; ino: number }>();
    const root = path.resolve('/tmp/large-project');
    dirWatchers.set(root, { watcher: makeFakeWatcher(), ino: 1 });
    for (let i = 0; i < 999; i++) {
      const dir = path.join(root, `pkg-${Math.floor(i / 50)}`, `mod-${i}`);
      dirWatchers.set(dir, { watcher: makeFakeWatcher(), ino: i + 2 });
    }

    const tempPaths: string[] = [];
    for (let i = 0; i < 1000; i++) {
      tempPaths.push(path.join(root, `pkg-${i % 20}`, `mod-${i % 999}`, `.file-${i}.tsx.swp`));
    }

    const start = performance.now();
    let totalEvicted = 0;
    for (const p of tempPaths) {
      totalEvicted += evictDirWatchersTree(dirWatchers, p);
    }
    const elapsedMs = performance.now() - start;

    expect(totalEvicted).toBe(0);
    expect(dirWatchers.size).toBe(1000);
    // O(D * E) baseline was ~28ms; O(1) guard is sub-millisecond (generous 15ms ceiling for CI)
    expect(elapsedMs).toBeLessThan(15);
  });
});
