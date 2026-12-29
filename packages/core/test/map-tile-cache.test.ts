import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MapTileCache, resolveMapTile } from '../src/map-renderer.ts';

const tileBytes = (seed: number) => new Uint8Array(200).fill(seed);

function countingFetch() {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(String(url));
    const seed = calls.length;
    return new Response(tileBytes(seed), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe('MapTileCache memory bound and request dedupe', () => {
  test('concurrent requests for the same tile share one network fetch', async () => {
    const { calls, fetchImpl } = countingFetch();
    const cache = new MapTileCache({ indexedDB: null, fetchImpl });
    const [a, b, c] = await Promise.all([
      cache.fetchTile(12, 3492, 1587),
      cache.fetchTile(12, 3492, 1587),
      cache.fetchTile(12, 3492, 1587),
    ]);
    expect(calls.length).toBe(1);
    expect(a.bytes).toEqual(b.bytes);
    expect(c.source).toBe('network');
    expect((await cache.fetchTile(12, 3492, 1587)).source).toBe('memory');
    expect(calls.length).toBe(1);
  });

  test('evicts least-recently-used tiles past the entry and byte limits', async () => {
    const { calls, fetchImpl } = countingFetch();
    const cache = new MapTileCache({ indexedDB: null, fetchImpl, maxMemoryEntries: 2 });
    await cache.fetchTile(1, 0, 0);
    await cache.fetchTile(1, 0, 1);
    expect((await cache.fetchTile(1, 0, 0)).source).toBe('memory'); // 0/0 is now most recent
    await cache.fetchTile(1, 1, 0); // evicts 0/1
    expect(cache.memoryStats).toEqual({ entries: 2, bytes: 400 });
    expect((await cache.fetchTile(1, 0, 0)).source).toBe('memory');
    expect((await cache.fetchTile(1, 0, 1)).source).toBe('network');
    expect(calls.length).toBe(4);

    const byteBound = new MapTileCache({ indexedDB: null, fetchImpl, maxMemoryBytes: 450 });
    for (let x = 0; x < 5; x++) await byteBound.fetchTile(2, x, 0);
    expect(byteBound.memoryStats).toEqual({ entries: 2, bytes: 400 });
  });
});

describe('resolveMapTile request dedupe', () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-map-dedupe-'));
  let hits = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      hits += 1;
      return new Response(tileBytes(7), { headers: { 'Content-Type': 'image/png' } });
    },
  });
  afterAll(() => {
    server.stop(true);
    fs.rmSync(cacheDir, { recursive: true, force: true });
  });

  test('concurrent resolves of one uncached tile hit the upstream server once', async () => {
    const opts = {
      z: 5,
      x: 10,
      y: 12,
      cacheDir,
      tileUrlTemplate: `http://127.0.0.1:${server.port}/{z}/{x}/{y}.png`,
    };
    const results = await Promise.all([resolveMapTile(opts), resolveMapTile(opts), resolveMapTile(opts)]);
    expect(hits).toBe(1);
    expect(results.every((r) => r.source === 'network')).toBe(true);
    expect((await resolveMapTile(opts)).source).toBe('cache');
    expect(hits).toBe(1);
  });
});
