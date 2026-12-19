import { afterEach, describe, expect, test } from 'bun:test';
import { NetworkReplayTape } from '../src/network-replay.ts';

const realFetch = globalThis.fetch;

function fakeFetch(respond: (url: string) => Response): typeof fetch {
  const impl = async (input: string | URL | Request): Promise<Response> =>
    respond(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  return Object.assign(impl, { preconnect: realFetch.preconnect });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('NetworkReplayTape global fetch interception', () => {
  test('overlapping withGlobalFetch calls finishing out of order stay offline and restore the original fetch', async () => {
    const liveCalls: string[] = [];
    const liveFetch = fakeFetch((url) => {
      liveCalls.push(url);
      return new Response('live', { status: 200 });
    });
    globalThis.fetch = liveFetch;

    const tapeA = new NetworkReplayTape();
    tapeA.recordJson('GET', 'https://a.test/a', { tape: 'A' });
    const tapeB = new NetworkReplayTape();
    tapeB.recordJson('GET', 'https://b.test/b', { tape: 'B' });

    const gateA = deferred();
    const gateB = deferred();
    const runA = tapeA.withGlobalFetch(async () => {
      await gateA.promise;
    });
    const runB = tapeB.withGlobalFetch(async () => {
      await gateB.promise;
      const res = await fetch('https://b.test/b');
      return res.text();
    });

    // A finishes first while B's fn is still in flight.
    gateA.resolve();
    await runA;
    gateB.resolve();
    expect(await runB).toBe(JSON.stringify({ tape: 'B' }));
    expect(liveCalls).toEqual([]);
    expect(globalThis.fetch).toBe(liveFetch);
  });

  test('restore functions from installGlobalFetch can run in any order', () => {
    const liveFetch = fakeFetch(() => new Response('live'));
    globalThis.fetch = liveFetch;
    const tapeA = new NetworkReplayTape();
    const tapeB = new NetworkReplayTape();

    const restoreA = tapeA.installGlobalFetch();
    const fetchA = globalThis.fetch;
    const restoreB = tapeB.installGlobalFetch();
    const fetchB = globalThis.fetch;
    expect(fetchB).not.toBe(fetchA);

    restoreA();
    expect(globalThis.fetch).toBe(fetchB);
    restoreA();
    expect(globalThis.fetch).toBe(fetchB);
    restoreB();
    expect(globalThis.fetch).toBe(liveFetch);
  });

  test('restore hands back a fetch assigned outside the tape between installs', () => {
    globalThis.fetch = fakeFetch(() => new Response('live'));
    const outsideFetch = fakeFetch(() => new Response('outside'));

    const restoreA = new NetworkReplayTape().installGlobalFetch();
    globalThis.fetch = outsideFetch;
    const restoreB = new NetworkReplayTape().installGlobalFetch();
    restoreB();
    expect(globalThis.fetch).toBe(outsideFetch);
    restoreA();
    expect(globalThis.fetch).toBe(outsideFetch);
  });

  test('an install whose restore is never called does not affect later installs', () => {
    globalThis.fetch = fakeFetch(() => new Response('live'));
    new NetworkReplayTape().installGlobalFetch();
    const replacedFetch = fakeFetch(() => new Response('replaced'));
    globalThis.fetch = replacedFetch;

    const restore = new NetworkReplayTape().installGlobalFetch();
    restore();
    expect(globalThis.fetch).toBe(replacedFetch);
  });
});
