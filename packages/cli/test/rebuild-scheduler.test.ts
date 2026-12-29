import { afterAll, describe, expect, test } from 'bun:test';
import { createRebuildScheduler } from '../src/rebuild-scheduler.ts';

const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('dev-server-alive') });

afterAll(() => {
  server.stop(true);
});

/** A build backed by a real child process that only exits when the test releases it. */
function createGatedBuilds() {
  const gates: Array<ReturnType<typeof Bun.spawn>> = [];
  const startWaiters: Array<() => void> = [];
  return {
    gates,
    build: async (): Promise<number> => {
      const proc = Bun.spawn(['cat'], { stdin: 'pipe', stdout: 'ignore' });
      gates.push(proc);
      startWaiters.shift()?.();
      await proc.exited;
      return gates.length;
    },
    nextStart(): Promise<void> {
      return new Promise((resolve) => startWaiters.push(resolve));
    },
    release(index: number) {
      (gates[index]!.stdin as import('bun').FileSink).end();
    },
  };
}

describe('SwiftWasm watch rebuild scheduler', () => {
  test('dev server answers HTTP while a rebuild is in flight, and overlapping requests coalesce into one follow-up build', async () => {
    const builds = createGatedBuilds();
    const built: Array<[number, string]> = [];
    const scheduler = createRebuildScheduler({
      build: builds.build,
      onBuilt: (result, reason) => built.push([result, reason]),
      onError: (err) => {
        throw err;
      },
    });

    const firstStarted = builds.nextStart();
    const done = scheduler.request('A.swift');
    await firstStarted;
    expect(scheduler.isBuilding()).toBe(true);
    expect(await (await fetch(server.url)).text()).toBe('dev-server-alive');

    expect(scheduler.request('B.swift')).toBe(done);
    expect(scheduler.request('C.swift')).toBe(done);
    expect(builds.gates.length).toBe(1);

    const followUpStarted = builds.nextStart();
    builds.release(0);
    await followUpStarted;
    expect(await (await fetch(server.url)).text()).toBe('dev-server-alive');
    builds.release(1);
    await done;

    expect(builds.gates.length).toBe(2);
    expect(built).toEqual([
      [1, 'A.swift'],
      [2, 'C.swift'],
    ]);
    expect(scheduler.isBuilding()).toBe(false);
  });

  test('a failed rebuild reports the error and the next request builds again', async () => {
    const errors: string[] = [];
    const built: string[] = [];
    let attempt = 0;
    const scheduler = createRebuildScheduler({
      build: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('swiftc failed');
        return attempt;
      },
      onBuilt: (_result, reason) => built.push(reason),
      onError: (err, reason) => errors.push(`${reason}: ${(err as Error).message}`),
    });

    await scheduler.request('Bad.swift');
    await scheduler.request('Fixed.swift');
    expect(errors).toEqual(['Bad.swift: swiftc failed']);
    expect(built).toEqual(['Fixed.swift']);
    expect(scheduler.isBuilding()).toBe(false);
  });
});
