import { describe, expect, test } from 'bun:test';
import { InteractionManager } from '../src/index.ts';

describe('InteractionManager PromiseTask (RN TaskQueue semantics)', () => {
  test('tasks scheduled inside a PromiseTask run before tasks queued after it', async () => {
    const order: string[] = [];
    InteractionManager.runAfterInteractions({
      name: 'outer',
      gen: async () => {
        await InteractionManager.runAfterInteractions(() => {
          order.push('sub');
        });
        order.push('outer-done');
      },
    });
    await InteractionManager.runAfterInteractions(() => {
      order.push('after');
    });
    expect(order).toEqual(['sub', 'outer-done', 'after']);
  });

  test('cancel() removes a task queued inside a PromiseTask', async () => {
    const order: string[] = [];
    InteractionManager.runAfterInteractions({
      name: 'outer',
      gen: async () => {
        InteractionManager.runAfterInteractions(() => {
          order.push('cancelled');
        }).cancel();
        await InteractionManager.runAfterInteractions(() => {
          order.push('sub');
        });
      },
    });
    await InteractionManager.runAfterInteractions(() => {
      order.push('after');
    });
    expect(order).toEqual(['sub', 'after']);
  });
});
