import { describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WASM_CACHE_DB_NAME,
  WASM_CACHE_STORE_NAME,
  MemoryWasmByteCache,
  assertValidWasmCacheBytes,
  buildWasmCacheKey,
  computeSha256Hex,
  loadSwiftWasmWithCache,
  type SwiftWasmBootTelemetry,
} from '../src/swiftwasm-runtime.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const LANDMARKS_WASM_PATH = path.join(REPO_ROOT, 'packages/web/public/openpeach_landmarks.wasm');
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
].filter((candidate): candidate is string => Boolean(candidate));
const CHROME_BIN = CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? '';

// Minimal valid WebAssembly module (empty module: magic + version)
const MINIMAL_WASM_V1 = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
// Valid WebAssembly module with a custom section ("v2") so bytes & SHA-256 differ from V1
const MINIMAL_WASM_V2 = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x00, 0x03, 0x02, 0x76, 0x32,
]);

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Array<(params: any) => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) {
            p.reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
          } else {
            p.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const fns = this.listeners.get(msg.method);
        if (fns) {
          for (const fn of fns) fn(msg.params);
        }
      }
    };
  }

  static connect(wsUrl: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => reject(new Error('CDP WebSocket connect timed out')), 10_000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(new CdpClient(ws));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket connect failed'));
      };
    });
  }

  on(method: string, fn: (params: any) => void) {
    const arr = this.listeners.get(method) ?? [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call timed out: ${method}`));
      }, 30_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const res = await this.send<any>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Browser eval exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for HTTP ${url}`);
}

async function waitForCondition<T>(
  fn: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 30_000
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

describe('SwiftWasm Streaming Compilation & IndexedDB Byte Cache (Unit)', () => {
  it('rejects storing WebAssembly.Module directly and only accepts raw Uint8Array/ArrayBuffer bytes', async () => {
    const mod = await WebAssembly.compile(MINIMAL_WASM_V1);
    expect(() => assertValidWasmCacheBytes(mod)).toThrow(/DataCloneError/);

    const cache = new MemoryWasmByteCache();
    await expect(
      cache.put({
        cacheKey: buildWasmCacheKey('/test.wasm', '"etag-1"'),
        url: '/test.wasm',
        etag: '"etag-1"',
        sha256: null,
        bytes: mod as unknown as Uint8Array,
        byteLength: MINIMAL_WASM_V1.byteLength,
        storedAt: Date.now(),
      })
    ).rejects.toThrow(/DataCloneError/);

    // Accepts ArrayBuffer and Uint8Array cleanly
    const fromBuf = assertValidWasmCacheBytes(MINIMAL_WASM_V1.buffer.slice(0));
    expect(fromBuf).toBeInstanceOf(Uint8Array);
    expect(fromBuf.byteLength).toBe(MINIMAL_WASM_V1.byteLength);
  });

  it('caches raw bytes on cold fetch and skips network transfer (wasmFetchMs === 0) on warm hit', async () => {
    const cache = new MemoryWasmByteCache();
    const calls: Array<{ method: string; url: string }> = [];
    const etagV1 = '"sha256-v1-test"';

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url });
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': 'application/wasm',
            ETag: etagV1,
          },
        });
      }
      return new Response(MINIMAL_WASM_V1.slice(), {
        status: 200,
        headers: {
          'Content-Type': 'application/wasm',
          ETag: etagV1,
        },
      });
    }) as unknown as typeof fetch;

    // 1. Cold load
    const cold = await loadSwiftWasmWithCache({
      url: '/mock_landmarks.wasm',
      cache,
      fetchFn: mockFetch,
    });
    expect(cold.telemetry.cacheHit).toBe(false);
    expect(cold.telemetry.cacheInvalidated).toBe(false);
    expect(cold.telemetry.wasmFetchMs).toBeGreaterThan(0);
    expect(cold.telemetry.etag).toBe(etagV1);
    expect(cold.telemetry.byteLength).toBe(MINIMAL_WASM_V1.byteLength);
    expect(cold.module).toBeInstanceOf(WebAssembly.Module);
    expect(calls.filter((c) => c.method === 'GET').length).toBe(1);

    // Verify stored cache entry holds raw Uint8Array bytes, never WebAssembly.Module
    const stored = await cache.getByUrl('/mock_landmarks.wasm');
    expect(stored).not.toBeNull();
    expect(stored!.bytes).toBeInstanceOf(Uint8Array);
    expect(stored!.bytes instanceof WebAssembly.Module).toBe(false);
    expect(stored!.cacheKey).toBe(buildWasmCacheKey('/mock_landmarks.wasm', etagV1));

    // 2. Warm reload (HEAD validates matching ETag, skips GET body transfer completely)
    const warm = await loadSwiftWasmWithCache({
      url: '/mock_landmarks.wasm',
      cache,
      fetchFn: mockFetch,
    });
    expect(warm.telemetry.cacheHit).toBe(true);
    expect(warm.telemetry.wasmFetchMs).toBe(0);
    expect(warm.telemetry.etag).toBe(etagV1);
    expect(warm.telemetry.byteLength).toBe(MINIMAL_WASM_V1.byteLength);
    expect(warm.bytes).toBeInstanceOf(Uint8Array);
    // Still only 1 GET call total!
    expect(calls.filter((c) => c.method === 'GET').length).toBe(1);
    expect(calls.filter((c) => c.method === 'HEAD').length).toBe(1);

    // Instantiate directly from cached bytes via WebAssembly.instantiate(cachedBytes, imports)
    const instResult = await WebAssembly.instantiate(warm.bytes, {});
    expect(instResult.instance).toBeInstanceOf(WebAssembly.Instance);
  });

  it("compiles what streaming can't, and says why a module is invalid", async () => {
    const serve = (bytes: Uint8Array, type: string) =>
      loadSwiftWasmWithCache({
        url: '/app.wasm',
        fetchFn: (async () => new Response(bytes.slice(), { headers: { 'Content-Type': type } })) as unknown as typeof fetch,
      });
    const { module, telemetry } = await serve(MINIMAL_WASM_V2, 'text/plain');
    expect(module).toBeInstanceOf(WebAssembly.Module);
    expect(telemetry.streamingCompiled).toBe(false);

    // A type section that is longer than the module.
    const invalid = new Uint8Array([...MINIMAL_WASM_V1, 0x01, 0x05]);
    const reason = await WebAssembly.compile(invalid).then(() => 'valid', (error: Error) => error.message);
    await expect(serve(invalid, 'application/wasm')).rejects.toThrow(reason);
  });

  it('invalidates stale cache entry and re-fetches fresh .wasm on ETag or SHA-256 mismatch', async () => {
    const cache = new MemoryWasmByteCache();
    let currentVersion: 1 | 2 = 1;
    let getCount = 0;

    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const etag = currentVersion === 1 ? '"sha256-v1"' : '"sha256-v2"';
      const payload = currentVersion === 1 ? MINIMAL_WASM_V1 : MINIMAL_WASM_V2;
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'Content-Type': 'application/wasm', ETag: etag },
        });
      }
      getCount += 1;
      return new Response(payload.slice(), {
        status: 200,
        headers: { 'Content-Type': 'application/wasm', ETag: etag },
      });
    }) as unknown as typeof fetch;

    // Cold load v1
    const first = await loadSwiftWasmWithCache({
      url: '/versioned.wasm',
      cache,
      fetchFn: mockFetch,
    });
    expect(first.telemetry.cacheHit).toBe(false);
    expect(first.telemetry.etag).toBe('"sha256-v1"');
    expect(getCount).toBe(1);

    // Server updates to v2 -> HEAD ETag mismatch triggers invalidation & fresh GET
    currentVersion = 2;
    const second = await loadSwiftWasmWithCache({
      url: '/versioned.wasm',
      cache,
      fetchFn: mockFetch,
    });
    expect(second.telemetry.cacheHit).toBe(false);
    expect(second.telemetry.cacheInvalidated).toBe(true);
    expect(second.telemetry.etag).toBe('"sha256-v2"');
    expect(second.telemetry.byteLength).toBe(MINIMAL_WASM_V2.byteLength);
    expect(getCount).toBe(2);

    const updatedEntry = await cache.getByUrl('/versioned.wasm');
    expect(updatedEntry?.etag).toBe('"sha256-v2"');
    expect(updatedEntry?.byteLength).toBe(MINIMAL_WASM_V2.byteLength);

    // SHA-256 mismatch check via expectedSha256 also invalidates
    const v2Sha = await computeSha256Hex(MINIMAL_WASM_V2);
    const shaHit = await loadSwiftWasmWithCache({
      url: '/versioned.wasm',
      cache,
      fetchFn: mockFetch,
      expectedSha256: v2Sha,
    });
    expect(shaHit.telemetry.cacheHit).toBe(true);
    expect(shaHit.telemetry.wasmFetchMs).toBe(0);
    expect(getCount).toBe(2);

    const shaMismatch = await loadSwiftWasmWithCache({
      url: '/versioned.wasm',
      cache,
      fetchFn: mockFetch,
      expectedSha256: '0000000000000000000000000000000000000000000000000000000000000000',
    });
    expect(shaMismatch.telemetry.cacheHit).toBe(false);
    expect(shaMismatch.telemetry.cacheInvalidated).toBe(true);
    expect(getCount).toBe(3);
  });
});

describe('SwiftWasm Headless Chrome CDP Cold vs Warm IndexedDB Benchmark', () => {
  it.skipIf(!CHROME_BIN || !fs.existsSync(LANDMARKS_WASM_PATH))(
    'streams & caches openpeach_landmarks.wasm on cold load, hits IndexedDB (<1500ms, wasmFetchMs===0) on warm reload, and invalidates on ETag mismatch',
    async () => {
      expect(fs.existsSync(CHROME_BIN)).toBe(true);
      expect(fs.existsSync(LANDMARKS_WASM_PATH)).toBe(true);

      const serverPort = 4500 + Math.floor(Math.random() * 400);
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-t17-chrome-'));
      const baseUrl = `http://127.0.0.1:${serverPort}`;

      const serverProc = Bun.spawn(
        ['bun', 'packages/cli/src/cli.ts', 'serve', '--port', String(serverPort)],
        {
          cwd: REPO_ROOT,
          stdout: 'pipe',
          stderr: 'pipe',
        }
      );

      let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
      let cdp: CdpClient | null = null;
      const consoleErrors: string[] = [];
      const pageExceptions: string[] = [];

      try {
        await waitForHttp(`${baseUrl}/`);

        // Verify server sends Content-Type: application/wasm, gzip, and SHA-256 ETag
        const headResp = await fetch(`${baseUrl}/openpeach_landmarks.wasm`, { method: 'HEAD' });
        expect(headResp.status).toBe(200);
        expect(headResp.headers.get('content-type')).toBe('application/wasm');
        const serverEtag = headResp.headers.get('etag');
        expect(serverEtag).toBeTruthy();
        expect(serverEtag!).toMatch(/^"sha256-[0-9a-f]{64}"$/);

        const gzResp = await fetch(`${baseUrl}/openpeach_landmarks.wasm`, {
          headers: { 'Accept-Encoding': 'gzip' },
        });
        expect(gzResp.status).toBe(200);
        expect(gzResp.headers.get('content-type')).toBe('application/wasm');
        expect(gzResp.headers.get('etag')).toBe(serverEtag);

        // Launch Headless Chrome with isolated user-data-dir so IndexedDB starts empty
        chromeProc = Bun.spawn(
          [
            CHROME_BIN,
            '--headless=new',
            '--remote-debugging-port=0',
            `--user-data-dir=${userDataDir}`,
            '--window-size=1280,960',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            '--disable-default-apps',
            '--disable-extensions',
            '--disable-sync',
            'about:blank',
          ],
          {
            cwd: REPO_ROOT,
            stdout: 'pipe',
            stderr: 'pipe',
          }
        );

        const activePortFile = path.join(userDataDir, 'DevToolsActivePort');
        const debugPort = await waitForCondition(async () => {
          if (!fs.existsSync(activePortFile)) return null;
          const firstLine = fs.readFileSync(activePortFile, 'utf8').trim().split(/\r?\n/)[0]?.trim();
          const port = Number(firstLine);
          if (!Number.isInteger(port) || port <= 0) return null;
          try {
            const res = await fetch(`http://127.0.0.1:${port}/json/version`);
            return res.ok ? port : null;
          } catch {
            return null;
          }
        }, 'Chrome DevToolsActivePort');

        const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()) as any[];
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        expect(pageTarget).toBeTruthy();

        cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');

        cdp.on('Runtime.consoleAPICalled', (params) => {
          if (params.type === 'error') {
            const text = (params.args || []).map((a: any) => a.value ?? a.description ?? '').join(' ');
            consoleErrors.push(text);
          }
        });
        cdp.on('Runtime.exceptionThrown', (params) => {
          pageExceptions.push(
            params.exceptionDetails?.exception?.description ||
              params.exceptionDetails?.text ||
              'unknown exception'
          );
        });

        const waitForLandmarksReady = async (label: string) => {
          return await waitForCondition(async () => {
            const snap = await cdp!.eval<{
              telemetry: SwiftWasmBootTelemetry | null;
              hasCanvas: boolean;
              canvasW: number;
              canvasH: number;
              statusText: string;
            }>(`(() => {
              const t = window.__OPENPEACH_WASM_TELEMETRY__ || null;
              const canvas = document.querySelector('canvas');
              const status = document.querySelector('#status-pill, #target-status, .status')?.textContent || '';
              return {
                telemetry: t,
                hasCanvas: Boolean(canvas && canvas.width > 0 && canvas.height > 0),
                canvasW: canvas ? canvas.width : 0,
                canvasH: canvas ? canvas.height : 0,
                statusText: status,
              };
            })()`);
            if (snap && snap.telemetry && snap.telemetry.byteLength > 0 && snap.hasCanvas) {
              return snap;
            }
            return null;
          }, label, 45_000);
        };

        // -----------------------------------------------------------------
        // 1. Cold Load: streaming compile + store raw bytes in IndexedDB
        // -----------------------------------------------------------------
        await cdp.send('Page.navigate', { url: `${baseUrl}/?target=landmarks-wasm` });
        const coldSnap = await waitForLandmarksReady('cold landmarks-wasm boot');
        const cold = coldSnap.telemetry!;

        expect(cold.cacheHit).toBe(false);
        expect(cold.cacheInvalidated).toBe(false);
        expect(cold.streamingCompiled).toBe(true);
        expect(cold.wasmFetchMs).toBeGreaterThan(0);
        expect(cold.wasmCompileMs).toBeGreaterThan(0);
        expect(cold.firstFrameMs).toBeGreaterThan(0);
        expect(cold.etag).toBe(serverEtag);
        expect(cold.byteLength).toBeGreaterThan(1_000_000);

        // Verify Chromium IndexedDB holds raw Uint8Array bytes (NOT WebAssembly.Module)
        const idbInspection = await cdp.eval<{
          found: boolean;
          isUint8Array: boolean;
          isWasmModule: boolean;
          byteLength: number;
          etag: string | null;
          cacheKey: string | null;
        }>(`(async () => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(${JSON.stringify(WASM_CACHE_DB_NAME)}, 1);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          const rec = await new Promise((resolve, reject) => {
            const tx = db.transaction(${JSON.stringify(WASM_CACHE_STORE_NAME)}, 'readonly');
            const req = tx.objectStore(${JSON.stringify(WASM_CACHE_STORE_NAME)}).get('/openpeach_landmarks.wasm');
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
          });
          db.close();
          if (!rec) return { found: false, isUint8Array: false, isWasmModule: false, byteLength: 0, etag: null, cacheKey: null };
          return {
            found: true,
            isUint8Array: rec.bytes instanceof Uint8Array,
            isWasmModule: rec.bytes instanceof WebAssembly.Module,
            byteLength: rec.bytes ? rec.bytes.byteLength : 0,
            etag: rec.etag || null,
            cacheKey: rec.cacheKey || null,
          };
        })()`);

        expect(idbInspection.found).toBe(true);
        expect(idbInspection.isUint8Array).toBe(true);
        expect(idbInspection.isWasmModule).toBe(false);
        expect(idbInspection.byteLength).toBe(cold.byteLength);
        expect(idbInspection.etag).toBe(serverEtag);
        expect(idbInspection.cacheKey).toBe(buildWasmCacheKey('/openpeach_landmarks.wasm', serverEtag!));

        // -----------------------------------------------------------------
        // 2. Warm Reload: IndexedDB hit, wasmFetchMs === 0, firstFrameMs < 1500
        // -----------------------------------------------------------------
        await cdp.send('Page.reload', { ignoreCache: false });
        const warmSnap = await waitForLandmarksReady('warm landmarks-wasm reload');
        const warm = warmSnap.telemetry!;

        expect(warm.cacheHit).toBe(true);
        expect(warm.cacheInvalidated).toBe(false);
        expect(warm.wasmFetchMs).toBe(0);
        expect(warm.firstFrameMs).toBeLessThan(1500);
        expect(warm.etag).toBe(serverEtag);
        expect(warm.byteLength).toBe(cold.byteLength);
        expect(warmSnap.canvasW).toBeGreaterThan(0);
        expect(warmSnap.canvasH).toBeGreaterThan(0);

        // -----------------------------------------------------------------
        // 3. ETag Mismatch: poison cached ETag -> reload invalidates & re-fetches
        // -----------------------------------------------------------------
        const poisoned = await cdp.eval<boolean>(`(async () => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(${JSON.stringify(WASM_CACHE_DB_NAME)}, 1);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          await new Promise((resolve, reject) => {
            const tx = db.transaction(${JSON.stringify(WASM_CACHE_STORE_NAME)}, 'readwrite');
            const store = tx.objectStore(${JSON.stringify(WASM_CACHE_STORE_NAME)});
            const getReq = store.get('/openpeach_landmarks.wasm');
            getReq.onsuccess = () => {
              const rec = getReq.result;
              rec.etag = '"sha256-stale-outdated-etag"';
              rec.cacheKey = '/openpeach_landmarks.wasm::"sha256-stale-outdated-etag"';
              store.put(rec);
            };
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
          });
          db.close();
          return true;
        })()`);
        expect(poisoned).toBe(true);

        await cdp.send('Page.reload', { ignoreCache: false });
        const invalidatedSnap = await waitForLandmarksReady('post-invalidation landmarks-wasm reload');
        const invalidated = invalidatedSnap.telemetry!;

        expect(invalidated.cacheHit).toBe(false);
        expect(invalidated.cacheInvalidated).toBe(true);
        expect(invalidated.streamingCompiled).toBe(true);
        expect(invalidated.wasmFetchMs).toBeGreaterThan(0);
        expect(invalidated.etag).toBe(serverEtag);
        expect(invalidated.byteLength).toBe(cold.byteLength);

        // Verify zero console errors & zero uncaught exceptions across all 3 loads
        expect(consoleErrors).toEqual([]);
        expect(pageExceptions).toEqual([]);

        // Log structured benchmark metrics for evidence capture
        console.log(
          JSON.stringify(
            {
              benchmark: 'swiftwasm-idb-cache-cdp',
              serverEtag,
              cold,
              warm,
              invalidated,
              idbInspection,
            },
            null,
            2
          )
        );
      } finally {
        if (cdp) cdp.close();
        if (chromeProc) {
          try {
            chromeProc.kill('SIGKILL');
            await chromeProc.exited;
          } catch {
            // ignore
          }
        }
        try {
          serverProc.kill('SIGKILL');
          await serverProc.exited;
        } catch {
          // ignore
        }
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    },
    90_000
  );
});
