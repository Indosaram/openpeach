import { describe, expect, test } from 'bun:test';
import { createStorageBridges } from '../src/runtime/storage.ts';

describe('AsyncStorage operations run serially in call order (native SerialExecutor semantics)', () => {
  test('concurrent mergeItem calls on one key both apply', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    await Promise.all([
      store.mergeItem('profile', JSON.stringify({ a: 1 })),
      store.mergeItem('profile', JSON.stringify({ b: 2 })),
    ]);
    expect(JSON.parse((await store.getItem('profile')) ?? 'null')).toEqual({ a: 1, b: 2 });
  });

  test('setItem called after mergeItem is not overwritten by the merge', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    await store.setItem('profile', JSON.stringify({ a: 1 }));
    await Promise.all([
      store.mergeItem('profile', JSON.stringify({ b: 2 })),
      store.setItem('profile', JSON.stringify({ c: 3 })),
    ]);
    expect(JSON.parse((await store.getItem('profile')) ?? 'null')).toEqual({ c: 3 });
  });

  test('clear() called after multiSet() leaves no keys behind', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    await Promise.all([
      store.multiSet([
        ['x', '1'],
        ['y', '1'],
      ]),
      store.clear(),
    ]);
    expect(await store.getAllKeys()).toEqual([]);
  });

  test('reset() called after multiSet() leaves no keys in the new driver', async () => {
    const bridges = createStorageBridges({ mode: 'memory' });
    await Promise.all([
      bridges.AsyncStorage.multiSet([
        ['x', '1'],
        ['y', '1'],
      ]),
      bridges.reset(),
    ]);
    expect(await bridges.AsyncStorage.getAllKeys()).toEqual([]);
  });

  test('a rejected operation does not block later ones', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    await store.setItem('profile', JSON.stringify({ a: 1 }));
    const rejected = store.mergeItem('profile', 'not json');
    const later = store.setItem('profile', JSON.stringify({ c: 3 }));
    await expect(rejected).rejects.toThrow(SyntaxError);
    await later;
    expect(JSON.parse((await store.getItem('profile')) ?? 'null')).toEqual({ c: 3 });
  });
});
