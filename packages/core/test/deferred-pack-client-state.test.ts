import { describe, expect, test } from 'bun:test';
import {
  DeferredPackLoader,
  DeferredPackVersionMismatchError,
  computeBrowserSha256Hex,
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
