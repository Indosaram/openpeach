import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface WorkerMessage {
  type?: string;
  [key: string]: unknown;
}

interface MockCanvas {
  width: number;
  height: number;
  getContextCalls: number;
  getContext: (kind: string) => Record<string, unknown> | null;
  addEventListener: () => void;
  removeEventListener: () => void;
}

function createMockCanvas(): MockCanvas {
  return {
    width: 0,
    height: 0,
    getContextCalls: 0,
    getContext(kind: string) {
      this.getContextCalls += 1;
      if (kind === '2d') {
        return {
          clearRect() {},
          save() {},
          restore() {},
          scale() {},
        };
      }
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
}

function loadWorkerWithFetch(fetchImpl: (url: string) => Promise<Response>) {
  const src = fs.readFileSync(WORKER_PATH, 'utf8');
  const messages: WorkerMessage[] = [];
  const mockSelf: {
    location: { href: string };
    postMessage: (msg: WorkerMessage) => void;
    onmessage?: (event: { data: WorkerMessage }) => Promise<void>;
  } = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage(msg: WorkerMessage) {
      messages.push(msg);
    },
  };

  const fn = new Function('self', 'performance', 'atob', 'fetch', src) as (
    selfArg: typeof mockSelf,
    perfArg: Performance,
    atobArg: typeof atob,
    fetchArg: (url: string) => Promise<Response>,
  ) => void;
  fn(mockSelf, performance, atob, fetchImpl);

  return {
    self: mockSelf,
    messages,
  };
}

describe('compositor-worker init vs dispose async race invariants', () => {
  test('dispose arriving during in-flight init cancels stale init without posting ready or initializing canvas', async () => {
    const wasmFetch = createDeferred<Response>();
    const fetchStarted = createDeferred<void>();

    const { self, messages } = loadWorkerWithFetch((url: string) => {
      if (url.includes('openpeach_engine.wasm')) {
        fetchStarted.resolve();
        return wasmFetch.promise;
      }
      return Promise.resolve(new Response('', { status: 404 }));
    });

    const canvas = createMockCanvas();
    const initPromise = self.onmessage!({
      data: {
        type: 'init',
        canvas,
        width: 393,
        height: 852,
        dpr: 1,
        baseUrl: 'http://localhost/',
      },
    });

    await fetchStarted.promise;

    // Dispose arrives while init is suspended on loadWasmEngine()
    await self.onmessage!({
      data: {
        type: 'dispose',
      },
    });
    expect(messages.map((m) => m.type)).toEqual(['disposed']);

    // Release the suspended WASM fetch so the stale init resumes
    wasmFetch.resolve(new Response('', { status: 404 }));
    await initPromise;

    // Stale init must NOT post 'ready' or allocate a 2D/WebGL context after dispose
    expect(messages.map((m) => m.type)).toEqual(['disposed']);
    expect(canvas.getContextCalls).toBe(0);
  });
});
