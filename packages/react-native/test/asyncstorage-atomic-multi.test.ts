import { describe, expect, test } from 'bun:test';
import { createStorageBridges } from '../src/runtime/storage.ts';

describe('AsyncStorage multiSet/multiMerge apply all pairs or none (native transaction semantics)', () => {
  test('multiSet with a non-string value writes no pair', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    await store.setItem('a', 'old');
    const pairs: [string, string][] = [
      ['a', 'new'],
      ['b', 'new'],
    ];
    Reflect.set(pairs[1], 1, 42);
    await expect(store.multiSet(pairs)).rejects.toThrow(TypeError);
    expect(await store.multiGet(['a', 'b'])).toEqual([
      ['a', 'old'],
      ['b', null],
    ]);
  });

  test('multiMerge with an unparsable value midway merges no pair', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    await store.multiSet([
      ['a', JSON.stringify({ x: 1 })],
      ['b', JSON.stringify({ y: 1 })],
    ]);
    await expect(
      store.multiMerge([
        ['a', JSON.stringify({ x: 2 })],
        ['b', 'not json'],
      ])
    ).rejects.toThrow(SyntaxError);
    expect(await store.multiGet(['a', 'b'])).toEqual([
      ['a', JSON.stringify({ x: 1 })],
      ['b', JSON.stringify({ y: 1 })],
    ]);
  });

  test('multiMerge with a non-string value merges no pair', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    const pairs: [string, string][] = [
      ['a', JSON.stringify({ x: 1 })],
      ['b', '{}'],
    ];
    Reflect.set(pairs[1], 1, 7);
    await expect(store.multiMerge(pairs)).rejects.toThrow(TypeError);
    expect(await store.getAllKeys()).toEqual([]);
  });

  test('multiMerge merges repeated keys in order within one batch', async () => {
    const { AsyncStorage: store } = createStorageBridges({ mode: 'memory' });
    await store.multiMerge([
      ['a', JSON.stringify({ x: 1 })],
      ['a', JSON.stringify({ y: 2 })],
    ]);
    expect(JSON.parse((await store.getItem('a')) ?? 'null')).toEqual({ x: 1, y: 2 });
  });
});
