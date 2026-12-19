import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { createStorageBridges } from '../src/runtime/storage.ts';

const tempDirs: string[] = [];

function createPersistedFixture(snapshot: {
  asyncStorage?: Record<string, string>;
  secureStore?: Record<string, string>;
}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-storage-race-'));
  tempDirs.push(dir);
  const filePath = path.join(dir, 'storage.json');
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      asyncStorage: snapshot.asyncStorage ?? {},
      secureStore: snapshot.secureStore ?? {},
    }),
    'utf8',
  );
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('MemoryFileDriver hydration concurrency invariants', () => {
  test('concurrent reads before initial hydration all observe persisted values', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-storage-race-'));
    tempDirs.push(dir);
    const persistPath = path.join(dir, 'storage.json');

    const writer = createStorageBridges({ mode: 'memory', persistPath });
    await writer.AsyncStorage.setItem('persisted', 'from-disk');
    await writer.SecureStore.setItemAsync('token', 'secret-from-disk');

    const bridges = createStorageBridges({ mode: 'memory', persistPath });

    const [first, second, secret] = await Promise.all([
      bridges.AsyncStorage.getItem('persisted'),
      bridges.AsyncStorage.getItem('persisted'),
      bridges.SecureStore.getItemAsync('token'),
    ]);

    expect(first).toBe('from-disk');
    expect(second).toBe('from-disk');
    expect(secret).toBe('secret-from-disk');
  });

  test('concurrent setItem during initial hydration is not clobbered when hydration finishes', async () => {
    const persistPath = createPersistedFixture({
      asyncStorage: { existing: 'v0' },
    });

    const bridges = createStorageBridges({ mode: 'memory', persistPath });

    const [existingBefore] = await Promise.all([
      bridges.AsyncStorage.getItem('existing'),
      bridges.AsyncStorage.setItem('added', 'v1'),
    ]);

    expect(existingBefore).toBe('v0');
    expect(await bridges.AsyncStorage.getItem('existing')).toBe('v0');
    expect(await bridges.AsyncStorage.getItem('added')).toBe('v1');
  });

  test('reset() during initial hydration is not resurrected by in-flight disk read', async () => {
    const persistPath = createPersistedFixture({
      asyncStorage: { stale: 'must-stay-cleared' },
    });

    const bridges = createStorageBridges({ mode: 'memory', persistPath });

    const readPromise = bridges.AsyncStorage.getItem('stale');
    await bridges.reset({ keepConfig: true });
    await readPromise;

    expect(await bridges.AsyncStorage.getItem('stale')).toBeNull();
  });
});
