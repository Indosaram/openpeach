import { describe, expect, test } from 'bun:test';
import {
  DeferredPackIntegrityError,
  DeferredPackLoader,
  DeferredPackVersionMismatchError,
  computeBrowserSha256Hex,
  type DeferredPackEntry,
  type DeferredPackManifest,
} from '../src/deferred-pack-client.ts';

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function makeManifest(
  version: string,
  manifestSha256: string,
  chunkPayload: Uint8Array
): Promise<DeferredPackManifest> {
  const chunkSha = await computeBrowserSha256Hex(chunkPayload);
  return {
    version,
    generatedAt: '2026-12-19T00:00:00.000Z',
    packEndpoint: `/sdk/deferred-pack-${version}.bin`,
    manifestSha256,
    startupByteSize: 100,
    deferredByteSize: chunkPayload.byteLength,
    totalByteSize: 100 + chunkPayload.byteLength,
    startup: [],
    deferred: [
      {
        name: 'font:Inter.ttf',
        tier: 'deferred',
        kind: 'font',
        contentType: 'font/ttf',
        offset: 0,
        length: chunkPayload.byteLength,
        byteSize: chunkPayload.byteLength,
        sha256: chunkSha,
      },
    ],
  };
}

describe('DeferredPackLoader state-machine invariants', () => {
  test('loadManifest does not poison this.manifest when expectedManifestSha256 mismatches', async () => {
    const v1Bytes = new TextEncoder().encode('chunk-v1-payload');
    const badBytes = new TextEncoder().encode('chunk-bad-payload');
    const v1Manifest = await makeManifest('v1', 'aaaa1111', v1Bytes);
    const badManifest = await makeManifest('bad', 'deadbeef', badBytes);

    let call = 0;
    const fetchImpl: typeof fetch = Object.assign(
      async (): Promise<Response> => {
        call += 1;
        const body = call === 1 ? v1Manifest : badManifest;
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
      { preconnect: () => {} }
    );

    const loader = new DeferredPackLoader({ fetchImpl });
    const loaded = await loader.loadManifest({ expectedManifestSha256: 'aaaa1111' });
    expect(loaded.manifestSha256).toBe('aaaa1111');

    // Attempt a forceRefresh that returns a mismatched manifest
    await expect(
      loader.loadManifest({ forceRefresh: true, expectedManifestSha256: 'bbbb2222' })
    ).rejects.toBeInstanceOf(DeferredPackVersionMismatchError);

    // Previously valid manifest must remain intact (not poisoned by 'deadbeef')
    expect(loader.getManifest()?.manifestSha256).toBe('aaaa1111');
  });

  test('loadManifest(forceRefresh) invalidates stale cached chunks when manifest version changes', async () => {
    const v1Bytes = new TextEncoder().encode('chunk-v1-payload');
    const v2Bytes = new TextEncoder().encode('chunk-v2-updated-payload');
    const v1Manifest = await makeManifest('v1', 'aaaa1111', v1Bytes);
    const v2Manifest = await makeManifest('v2', 'bbbb2222', v2Bytes);

    let activeManifest = v1Manifest;
    let activePack = v1Bytes;

    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/sdk/manifest.json')) {
        return new Response(JSON.stringify(activeManifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(activePack, {
        status: 206,
        headers: {
          'content-range': `bytes 0-${activePack.byteLength - 1}/${activePack.byteLength}`,
          'x-openpeach-manifest-sha256': activeManifest.manifestSha256 ?? '',
        },
      });
    }) as typeof fetch;

    const loader = new DeferredPackLoader({ fetchImpl });
    const chunk1 = await loader.fetchChunk('font:Inter.ttf');
    expect(new TextDecoder().decode(chunk1)).toBe('chunk-v1-payload');

    // Server rolls forward to v2 manifest + pack
    activeManifest = v2Manifest;
    activePack = v2Bytes;
    await loader.loadManifest({ forceRefresh: true, expectedManifestSha256: 'bbbb2222' });

    const chunk2 = await loader.fetchChunk('font:Inter.ttf');
    expect(new TextDecoder().decode(chunk2)).toBe('chunk-v2-updated-payload');
  });

  test('clearCache prevents an in-flight pre-clear fetch from resurrecting stale bytes into chunkCache', async () => {
    const v1Bytes = new TextEncoder().encode('chunk-v1-stale');
    const v2Bytes = new TextEncoder().encode('chunk-v2-fresh');
    const v1Manifest = await makeManifest('v1', 'aaaa1111', v1Bytes);

    const gate = createDeferred<Response>();
    let packCalls = 0;

    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/sdk/manifest.json')) {
        return new Response(JSON.stringify(v1Manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      packCalls += 1;
      if (packCalls === 1) {
        return gate.promise;
      }
      return new Response(v1Bytes, {
        status: 206,
        headers: {
          'content-range': `bytes 0-${v1Bytes.byteLength - 1}/${v1Bytes.byteLength}`,
          'x-openpeach-manifest-sha256': 'aaaa1111',
        },
      });
    }) as typeof fetch;

    const loader = new DeferredPackLoader({ fetchImpl });
    await loader.loadManifest();

    const firstPromise = loader.fetchChunk('font:Inter.ttf');
    // Clear cache while first fetch is still in flight
    loader.clearCache();

    // Now let the pre-clear fetch resolve
    gate.resolve(
      new Response(v1Bytes, {
        status: 206,
        headers: {
          'content-range': `bytes 0-${v1Bytes.byteLength - 1}/${v1Bytes.byteLength}`,
          'x-openpeach-manifest-sha256': 'aaaa1111',
        },
      })
    );
    await firstPromise;

    // A subsequent fetchChunk MUST NOT hit a resurrected cache entry from the pre-clear fetch
    expect(v2Bytes.byteLength).toBeGreaterThan(0);
    await loader.fetchChunk('font:Inter.ttf');
    expect(packCalls).toBe(2);
  });

  test('concurrent loadManifest(forceRefresh) does not let an older slower response overwrite a newer manifest', async () => {
    const v1Bytes = new TextEncoder().encode('v1-body');
    const v2Bytes = new TextEncoder().encode('v2-body');
    const v1Manifest = await makeManifest('v1', '1111aaaa', v1Bytes);
    const v2Manifest = await makeManifest('v2', '2222bbbb', v2Bytes);

    const req1Gate = createDeferred<Response>();
    const req2Gate = createDeferred<Response>();
    let manifestCall = 0;

    const fetchImpl: typeof fetch = Object.assign(
      async (): Promise<Response> => {
        manifestCall += 1;
        return manifestCall === 1 ? req1Gate.promise : req2Gate.promise;
      },
      { preconnect: () => {} }
    );

    const loader = new DeferredPackLoader({ fetchImpl });

    // Launch req1 first, then req2 concurrently
    const p1 = loader.loadManifest({ forceRefresh: true });
    const p2 = loader.loadManifest({ forceRefresh: true });

    // req2 finishes FIRST with newer v2 manifest
    req2Gate.resolve(
      new Response(JSON.stringify(v2Manifest), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    await p2;
    expect(loader.getManifest()?.manifestSha256).toBe('2222bbbb');

    // req1 finishes LATE with older v1 manifest — must NOT regress loader.getManifest() back to v1!
    req1Gate.resolve(
      new Response(JSON.stringify(v1Manifest), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    await p1;
    expect(loader.getManifest()?.manifestSha256).toBe('2222bbbb');
  });
});

async function makeMultiChunkPack(
  version: string,
  manifestSha256: string,
  chunkCount: number,
  chunkBytes: number
): Promise<{
  manifest: DeferredPackManifest;
  packBytes: Uint8Array<ArrayBuffer>;
  chunks: Uint8Array<ArrayBuffer>[];
}> {
  const packBytes = new Uint8Array(chunkCount * chunkBytes);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const deferred: DeferredPackEntry[] = [];

  for (let i = 0; i < chunkCount; i++) {
    const offset = i * chunkBytes;
    const chunk = new Uint8Array(chunkBytes);
    for (let j = 0; j < chunkBytes; j++) {
      chunk[j] = ((i + 1) * 31 + j) & 0xff;
    }
    packBytes.set(chunk, offset);
    chunks.push(chunk);
    const sha256 = await computeBrowserSha256Hex(chunk);
    deferred.push({
      name: `asset:chunk-${i}.bin`,
      tier: 'deferred',
      kind: 'asset',
      contentType: 'application/octet-stream',
      offset,
      length: chunkBytes,
      byteSize: chunkBytes,
      sha256,
    });
  }

  const manifest: DeferredPackManifest = {
    version,
    generatedAt: '2026-12-30T00:00:00.000Z',
    packEndpoint: `/sdk/deferred-pack-${version}.bin`,
    manifestSha256,
    startupByteSize: 100,
    deferredByteSize: packBytes.byteLength,
    totalByteSize: 100 + packBytes.byteLength,
    startup: [],
    deferred,
  };

  return { manifest, packBytes, chunks };
}

describe('DeferredPackLoader HTTP 200 Range-fallback full-pack caching & coalescing', () => {
  test('sequential 20-chunk HTTP 200 fallback makes only 1 HTTP request and verifies SHA-256 (rejecting corrupted slices)', async () => {
    const { manifest, packBytes, chunks } = await makeMultiChunkPack('v1', 'aaaa2020', 20, 4096);
    let packRequests = 0;

    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/sdk/manifest.json')) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      packRequests += 1;
      return new Response(packBytes, {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'x-openpeach-manifest-sha256': manifest.manifestSha256 ?? '',
        },
      });
    }) as typeof fetch;

    const loader = new DeferredPackLoader({ fetchImpl });
    for (let i = 0; i < 20; i++) {
      const got = await loader.fetchChunk(`asset:chunk-${i}.bin`);
      expect(got).toEqual(chunks[i]!);
    }

    expect(packRequests).toBe(1);
    const summary = loader.getTransferSummary();
    expect(summary.deferredBytesFetchedOverNetwork).toBe(packBytes.byteLength);
    expect(summary.fullFetchFallbackCount).toBe(1);
    expect(summary.deferredChunksFetched).toBe(20);
    // Once all 20 manifest entries are unpacked into chunkCache, fullPackBytes is released.
    expect((loader as unknown as { fullPackBytes: Uint8Array | null }).fullPackBytes).toBeNull();

    // Verify SHA-256 integrity is still enforced per slice on cached full-pack reads:
    const corruptedPack = packBytes.slice();
    corruptedPack[7 * 4096 + 10] ^= 0xff; // Flip a byte inside chunk #7
    let corruptPackRequests = 0;
    const corruptFetch: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/sdk/manifest.json')) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      corruptPackRequests += 1;
      return new Response(corruptedPack, { status: 200 });
    }) as typeof fetch;

    const corruptLoader = new DeferredPackLoader({ fetchImpl: corruptFetch });
    // Chunk 0 succeeds and caches the full pack
    expect(await corruptLoader.fetchChunk('asset:chunk-0.bin')).toEqual(chunks[0]!);
    // Chunk 7 slices from cached fullPackBytes and MUST fail SHA-256 verification
    await expect(corruptLoader.fetchChunk('asset:chunk-7.bin')).rejects.toBeInstanceOf(
      DeferredPackIntegrityError
    );
    expect(corruptPackRequests).toBe(1);
  });

  test('concurrent chunk fetches coalesce onto 1 in-flight HTTP 200 download (cold start and post-fallback)', async () => {
    const { manifest, packBytes, chunks } = await makeMultiChunkPack('v1', 'bbbb2020', 20, 2048);
    let packRequests = 0;
    const bodyGate = createDeferred<Uint8Array>();

    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/sdk/manifest.json')) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      packRequests += 1;
      // Return a Response whose arrayBuffer() waits on bodyGate to simulate streaming a slow 200 body
      return {
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'application/octet-stream',
          'x-openpeach-manifest-sha256': manifest.manifestSha256 ?? '',
        }),
        arrayBuffer: async () => (await bodyGate.promise).slice().buffer,
      } as unknown as Response;
    }) as typeof fetch;

    const loader = new DeferredPackLoader({ fetchImpl });
    await loader.loadManifest();

    const pendingAll = Promise.all(
      manifest.deferred.map((entry) => loader.fetchChunk(entry.name))
    );
    bodyGate.resolve(packBytes);
    const results = await pendingAll;

    expect(packRequests).toBe(1);
    for (let i = 0; i < 20; i++) {
      expect(results[i]).toEqual(chunks[i]!);
    }
    expect((loader as unknown as { fullPackBytes: Uint8Array | null }).fullPackBytes).toBeNull();
  });

  test('dropped connection mid-full-pack clears inFlightFullPack and recovers cleanly on retry', async () => {
    const { manifest, packBytes, chunks } = await makeMultiChunkPack('v1', 'cccc2020', 6, 1024);
    let packRequests = 0;

    const fetchImpl: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('/sdk/manifest.json')) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      packRequests += 1;
      if (packRequests === 1) {
        // Headers arrive as HTTP 200, then connection drops mid-body stream
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/octet-stream' }),
          arrayBuffer: async () => {
            throw new Error('ECONNRESET: connection dropped mid-pack');
          },
        } as unknown as Response;
      }
      return new Response(packBytes, { status: 200 });
    }) as typeof fetch;

    const loader = new DeferredPackLoader({ fetchImpl });
    await loader.loadManifest();

    // Concurrent batch fails when the connection drops mid-body
    const firstAttempt = await Promise.allSettled(
      manifest.deferred.map((e) => loader.fetchChunk(e.name))
    );
    expect(firstAttempt.every((r) => r.status === 'rejected')).toBe(true);
    expect(packRequests).toBe(1);
    // inFlightFullPack must be cleared and fullPackBytes must remain null
    expect(
      (loader as unknown as { inFlightFullPack: Promise<Uint8Array> | null }).inFlightFullPack
    ).toBeNull();
    expect((loader as unknown as { fullPackBytes: Uint8Array | null }).fullPackBytes).toBeNull();

    // Retry coalesces cleanly onto 1 new full-pack download and succeeds for all chunks
    const retryResults = await Promise.all(
      manifest.deferred.map((e) => loader.fetchChunk(e.name))
    );
    expect(packRequests).toBe(2);
    for (let i = 0; i < 6; i++) {
      expect(retryResults[i]).toEqual(chunks[i]!);
    }
    expect((loader as unknown as { fullPackBytes: Uint8Array | null }).fullPackBytes).toBeNull();
  });

  test('clearCache and manifest hash change clear fullPackBytes and rangeFallbackDetected cleanly', async () => {
    const v1 = await makeMultiChunkPack('v1', 'dddd1111', 3, 1024);
    const v2 = await makeMultiChunkPack('v2', 'eeee2222', 3, 1024);

    let active = v1;
    let serveRange206 = false;
    let packRequests = 0;

    const fetchImpl: typeof fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith('/sdk/manifest.json')) {
        return new Response(JSON.stringify(active.manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      packRequests += 1;
      if (serveRange206) {
        const range = new Headers(init?.headers).get('range');
        const match = range?.match(/^bytes=(\d+)-(\d+)$/);
        if (match) {
          const start = Number(match[1]);
          const end = Number(match[2]);
          const slice = active.packBytes.slice(start, end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              'content-range': `bytes ${start}-${end}/${active.packBytes.byteLength}`,
              'x-openpeach-manifest-sha256': active.manifest.manifestSha256 ?? '',
            },
          });
        }
      }
      return new Response(active.packBytes, {
        status: 200,
        headers: {
          'x-openpeach-manifest-sha256': active.manifest.manifestSha256 ?? '',
        },
      });
    }) as typeof fetch;

    const loader = new DeferredPackLoader({ fetchImpl });
    // Fetch only 1 of 3 chunks so fullPackBytes stays populated in memory
    expect(await loader.fetchChunk('asset:chunk-0.bin')).toEqual(v1.chunks[0]!);
    expect(packRequests).toBe(1);
    const internal = loader as unknown as {
      fullPackBytes: Uint8Array | null;
      rangeFallbackDetected: boolean;
    };
    expect(internal.fullPackBytes).not.toBeNull();
    expect(internal.rangeFallbackDetected).toBe(true);

    // clearCache() must reset both fullPackBytes and rangeFallbackDetected
    loader.clearCache();
    expect(internal.fullPackBytes).toBeNull();
    expect(internal.rangeFallbackDetected).toBe(false);

    // Re-populate under v1 HTTP 200 fallback, then roll forward to v2 manifest with Range 206 enabled
    expect(await loader.fetchChunk('asset:chunk-0.bin')).toEqual(v1.chunks[0]!);
    expect(internal.fullPackBytes).not.toBeNull();
    expect(internal.rangeFallbackDetected).toBe(true);

    active = v2;
    serveRange206 = true;
    await loader.loadManifest({ forceRefresh: true, expectedManifestSha256: 'eeee2222' });
    expect(internal.fullPackBytes).toBeNull();
    expect(internal.rangeFallbackDetected).toBe(false);

    // Fetching v2 chunk-0 should now use HTTP 206 Range cleanly
    const v2Chunk0 = await loader.fetchChunk('asset:chunk-0.bin');
    expect(v2Chunk0).toEqual(v2.chunks[0]!);
    const lastMetric = loader.getFetchHistory().at(-1)!;
    expect(lastMetric.status).toBe(206);
    expect(lastMetric.rangeFallbackFullFetch).toBe(false);
  });
});
