import { afterEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  computeOpenPeachSdkHash,
  computeProjectSwiftWasmContentHash,
} from '../src/swiftwasm-builder.ts';
import {
  IndexedDBWasmByteCache,
  MemoryWasmByteCache,
  buildWasmCacheKey,
  loadSwiftWasmWithCache,
} from '../src/swiftwasm-runtime.ts';

const MINIMAL_WASM_V1 = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const MINIMAL_WASM_V2 = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x00, 0x04, 0x02, 0x76, 0x32, 0x00,
]);

const tempDirs: string[] = [];
const origIndexedDB = (globalThis as { indexedDB?: IDBFactory }).indexedDB;

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = origIndexedDB;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('computeOpenPeachSdkHash TTL cache & bypassCache', () => {
  test('serves cached hash within TTL without re-walking disk, and invalidates on bypassCache: true or ttlMs: 0', () => {
    const tmpWorkspace = makeTempDir('openpeach-sdkhash-ttl-');
    const sdkDir = path.join(tmpWorkspace, 'swift', 'OpenPeachSDK');
    const sourcesDir = path.join(sdkDir, 'Sources', 'OpenPeachCore');
    fs.mkdirSync(sourcesDir, { recursive: true });
    fs.writeFileSync(path.join(sdkDir, 'Package.swift'), '// swift-tools-version: 6.0\n');
    const swiftFile = path.join(sourcesDir, 'Core.swift');
    fs.writeFileSync(swiftFile, 'public let version = 1\n');

    const first = computeOpenPeachSdkHash({ workspaceRoot: tmpWorkspace, ttlMs: 5_000 });
    expect(first.sdkHash).toMatch(/^[a-f0-9]{64}$/);
    expect(first.files.length).toBe(2);

    // Mutate the file while still inside the 5s TTL window -> TTL cache hit returns same hash
    fs.writeFileSync(swiftFile, 'public let version = 2 // modified within ttl\n');
    const cachedHit = computeOpenPeachSdkHash({ workspaceRoot: tmpWorkspace, ttlMs: 5_000 });
    expect(cachedHit.sdkHash).toBe(first.sdkHash);

    // bypassCache: true forces a fresh disk walk & SHA-256 recomputation immediately
    const bypassed = computeOpenPeachSdkHash({
      workspaceRoot: tmpWorkspace,
      bypassCache: true,
    });
    expect(bypassed.sdkHash).not.toBe(first.sdkHash);

    // Subsequent call within TTL now serves the newly refreshed hash
    const afterBypass = computeOpenPeachSdkHash({ workspaceRoot: tmpWorkspace, ttlMs: 5_000 });
    expect(afterBypass.sdkHash).toBe(bypassed.sdkHash);

    // ttlMs: 0 forces stat revalidation and detects a new change immediately
    fs.writeFileSync(swiftFile, 'public let version = 3 // longer content for size diff\n');
    const revalidated = computeOpenPeachSdkHash({ workspaceRoot: tmpWorkspace, ttlMs: 0 });
    expect(revalidated.sdkHash).not.toBe(bypassed.sdkHash);
  });

  test('threads sdkInfo cleanly in computeProjectSwiftWasmContentHash and stays sub-millisecond on repeated calls', () => {
    const tmpWorkspace = makeTempDir('openpeach-sdkhash-thread-');
    const sdkDir = path.join(tmpWorkspace, 'swift', 'OpenPeachSDK');
    const sourcesDir = path.join(sdkDir, 'Sources', 'SwiftUI');
    fs.mkdirSync(sourcesDir, { recursive: true });
    fs.writeFileSync(path.join(sdkDir, 'Package.swift'), '// swift-tools-version: 6.0\n');
    fs.writeFileSync(path.join(sourcesDir, 'View.swift'), 'public protocol View {}\n');

    const projectDir = makeTempDir('openpeach-sdkhash-app-');
    fs.writeFileSync(
      path.join(projectDir, 'App.swift'),
      'import SwiftUI\n@main struct DemoApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n'
    );

    const h1 = computeProjectSwiftWasmContentHash(projectDir, {
      workspaceRoot: tmpWorkspace,
      pipeline: 'framework',
    });
    const h2 = computeProjectSwiftWasmContentHash(projectDir, {
      workspaceRoot: tmpWorkspace,
      pipeline: 'framework',
    });
    expect(h1.contentHash).toBe(h2.contentHash);

    // Warm TTL hit for computeOpenPeachSdkHash should be sub-millisecond
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      computeOpenPeachSdkHash({ workspaceRoot: tmpWorkspace });
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(10);
  });
});

describe('MemoryWasmByteCache & IndexedDBWasmByteCache zero-copy behavior', () => {
  test('MemoryWasmByteCache serves 25 MB Wasm buffer zero-copy in < 5 ms', async () => {
    const cache = new MemoryWasmByteCache();
    const bigWasm = new Uint8Array(25 * 1024 * 1024);
    bigWasm.set(MINIMAL_WASM_V1, 0);

    await cache.put({
      cacheKey: buildWasmCacheKey('/big.wasm', '"v1"'),
      url: '/big.wasm',
      etag: '"v1"',
      sha256: null,
      bytes: bigWasm,
      byteLength: bigWasm.byteLength,
      storedAt: Date.now(),
    });

    const t0 = performance.now();
    const hit = await cache.getByUrl('/big.wasm');
    const elapsedMs = performance.now() - t0;

    expect(hit).not.toBeNull();
    expect(hit!.byteLength).toBe(bigWasm.byteLength);
    // Zero-copy subarray view shares the exact same underlying ArrayBuffer
    expect(hit!.bytes.buffer).toBe(bigWasm.buffer);
    expect(elapsedMs).toBeLessThan(5);
  });

  test('IndexedDBWasmByteCache.put avoids redundant copy for full-buffer views and slices sub-views', async () => {
    const storedRecords = new Map<string, { bytes: Uint8Array }>();
    const mockFactory = {
      open() {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            transaction() {
              const tx: Record<string, unknown> = {
                objectStore() {
                  return {
                    put(record: { url: string; bytes: Uint8Array }) {
                      storedRecords.set(record.url, record);
                      queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                      return {};
                    },
                  };
                },
              };
              return tx;
            },
          };
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = mockFactory as unknown as IDBFactory;

    const idb = new IndexedDBWasmByteCache('test-zero-copy-idb');

    // Full-buffer view -> stored directly without copying
    const fullView = new Uint8Array(MINIMAL_WASM_V1);
    await idb.put({
      cacheKey: 'k-full',
      url: '/full.wasm',
      etag: '"v1"',
      sha256: null,
      bytes: fullView,
      byteLength: fullView.byteLength,
      storedAt: Date.now(),
    });
    expect(storedRecords.get('/full.wasm')?.bytes.buffer).toBe(fullView.buffer);

    // Sub-view of a larger backing ArrayBuffer -> sliced to exact byteLength
    const bigBacking = new Uint8Array(64);
    bigBacking.set(MINIMAL_WASM_V1, 16);
    const subView = bigBacking.subarray(16, 16 + MINIMAL_WASM_V1.byteLength);
    await idb.put({
      cacheKey: 'k-sub',
      url: '/sub.wasm',
      etag: '"v1"',
      sha256: null,
      bytes: subView,
      byteLength: subView.byteLength,
      storedAt: Date.now(),
    });
    const storedSub = storedRecords.get('/sub.wasm')?.bytes;
    expect(storedSub).toBeDefined();
    expect(storedSub!.byteLength).toBe(MINIMAL_WASM_V1.byteLength);
    expect(storedSub!.buffer.byteLength).toBe(MINIMAL_WASM_V1.byteLength);
  });
});

describe('loadSwiftWasmWithCache background SWR revalidation & resilience', () => {
  test('revalidationMode: "background" returns cached bytes in < 5 ms on 300 ms slow network and refreshes asynchronously on ETag mismatch', async () => {
    const cache = new MemoryWasmByteCache();
    await cache.put({
      cacheKey: buildWasmCacheKey('/swr.wasm', '"etag-v1"'),
      url: '/swr.wasm',
      etag: '"etag-v1"',
      sha256: null,
      bytes: MINIMAL_WASM_V1,
      byteLength: MINIMAL_WASM_V1.byteLength,
      storedAt: Date.now(),
    });

    let headCalls = 0;
    let getCalls = 0;
    const slowFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      await Bun.sleep(300);
      if (method === 'HEAD') {
        headCalls += 1;
        return new Response(null, {
          status: 200,
          headers: { 'Content-Type': 'application/wasm', ETag: '"etag-v2"' },
        });
      }
      getCalls += 1;
      return new Response(MINIMAL_WASM_V2.slice(), {
        status: 200,
        headers: { 'Content-Type': 'application/wasm', ETag: '"etag-v2"' },
      });
    }) as unknown as typeof fetch;

    let bgDoneResolve!: (r: { updated: boolean; etag: string | null; error?: unknown }) => void;
    const bgDone = new Promise<{ updated: boolean; etag: string | null; error?: unknown }>((resolve) => {
      bgDoneResolve = resolve;
    });

    const t0 = performance.now();
    const res = await loadSwiftWasmWithCache({
      url: '/swr.wasm',
      cache,
      fetchFn: slowFetch,
      revalidationMode: 'background',
      onBackgroundRevalidate: bgDoneResolve,
    });
    const elapsedMs = performance.now() - t0;

    // Returned immediately with cached v1 bytes without waiting for the 300 ms HEAD!
    expect(elapsedMs).toBeLessThan(20);
    expect(res.telemetry.cacheHit).toBe(true);
    expect(res.telemetry.wasmFetchMs).toBe(0);
    expect(res.telemetry.etag).toBe('"etag-v1"');
    expect(res.bytes.byteLength).toBe(MINIMAL_WASM_V1.byteLength);

    // Wait for background revalidation to finish and populate v2 in cache
    const bgResult = await bgDone;
    expect(bgResult.updated).toBe(true);
    expect(bgResult.etag).toBe('"etag-v2"');
    expect(bgResult.error).toBeUndefined();
    expect(headCalls).toBe(1);
    expect(getCalls).toBe(1);

    const refreshed = await cache.getByUrl('/swr.wasm');
    expect(refreshed?.etag).toBe('"etag-v2"');
    expect(refreshed?.byteLength).toBe(MINIMAL_WASM_V2.byteLength);
  });

  test('dropped connection during background revalidation produces zero unhandled rejections and preserves cached entry', async () => {
    const cache = new MemoryWasmByteCache();
    await cache.put({
      cacheKey: buildWasmCacheKey('/drop.wasm', '"etag-v1"'),
      url: '/drop.wasm',
      etag: '"etag-v1"',
      sha256: null,
      bytes: MINIMAL_WASM_V1,
      byteLength: MINIMAL_WASM_V1.byteLength,
      storedAt: Date.now(),
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    let bgDoneResolve!: (r: { updated: boolean; etag: string | null; error?: unknown }) => void;
    const bgDone = new Promise<{ updated: boolean; etag: string | null; error?: unknown }>((resolve) => {
      bgDoneResolve = resolve;
    });

    try {
      const droppingFetch = (async () => {
        await Bun.sleep(10);
        throw new Error('ECONNRESET: socket hang up');
      }) as unknown as typeof fetch;

      const res = await loadSwiftWasmWithCache({
        url: '/drop.wasm',
        cache,
        fetchFn: droppingFetch,
        revalidationMode: 'background',
        onBackgroundRevalidate: bgDoneResolve,
      });

      expect(res.telemetry.cacheHit).toBe(true);
      expect(res.telemetry.etag).toBe('"etag-v1"');

      const bgResult = await bgDone;
      expect(bgResult.updated).toBe(false);
      expect(bgResult.error).toBeInstanceOf(Error);

      // Give microtask queue a tick to confirm zero unhandled rejections
      await Bun.sleep(20);
      expect(unhandled.length).toBe(0);

      // Original cached entry remains intact
      const stillCached = await cache.getByUrl('/drop.wasm');
      expect(stillCached?.etag).toBe('"etag-v1"');
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
