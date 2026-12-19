import { describe, expect, test } from 'bun:test';
import { DirectWorkerClient, type DaemonFetchLike } from '../src/daemon-client.ts';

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

describe('DirectWorkerClient.checkHealth token redaction invariants', () => {
  test('redacts in-flight request token even if clearSession() runs before network rejection', async () => {
    const tokenA = 'super-secret-worker-token-alpha-999';
    const deferred = createDeferred<Response>();
    const fetchImpl: DaemonFetchLike = () => deferred.promise;

    const client = new DirectWorkerClient({
      baseUrl: 'https://worker.example.test',
      token: tokenA,
      restoreFromSession: false,
      fetchImpl,
    });

    const healthPromise = client.checkHealth();
    client.clearSession();
    deferred.reject(new Error(`Connection refused for ${tokenA}`));

    const result = await healthPromise;
    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error).not.toContain(tokenA);
    expect(result.error).toContain('[REDACTED]');
  });

  test('redacts in-flight request token even if setSession() rotates token before 401 response', async () => {
    const tokenA = 'super-secret-worker-token-alpha-999';
    const tokenB = 'super-secret-worker-token-beta-888';
    const deferred = createDeferred<Response>();
    const fetchImpl: DaemonFetchLike = () => deferred.promise;

    const client = new DirectWorkerClient({
      baseUrl: 'https://worker.example.test',
      token: tokenA,
      restoreFromSession: false,
      fetchImpl,
    });

    const healthPromise = client.checkHealth();
    client.configure('https://worker.example.test', tokenB);
    deferred.resolve(
      new Response(JSON.stringify({ error: `Rejected credential ${tokenA}` }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const result = await healthPromise;
    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(401);
    expect(result.error).toBeDefined();
    expect(result.error).not.toContain(tokenA);
    expect(result.error).toContain('[REDACTED]');
  });
});
