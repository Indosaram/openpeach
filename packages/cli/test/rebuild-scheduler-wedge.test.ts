import { describe, expect, test } from 'bun:test';
import { createRebuildScheduler } from '../src/rebuild-scheduler.ts';

describe('RebuildScheduler error-path invariants', () => {
  test('throwing onError must not permanently wedge isBuilding() or future request() calls', async () => {
    let attempts = 0;
    const built: number[] = [];

    const scheduler = createRebuildScheduler<number>({
      build: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('compile failed');
        }
        return attempts;
      },
      onBuilt: (result) => {
        built.push(result);
      },
      onError: () => {
        throw new Error('telemetry sink exploded');
      },
    });

    await expect(scheduler.request('first.tsx')).rejects.toThrow(/telemetry sink exploded/);

    expect(scheduler.isBuilding()).toBe(false);
    await scheduler.request('second.tsx');
    expect(scheduler.isBuilding()).toBe(false);
    expect(built).toEqual([2]);
  });
});
