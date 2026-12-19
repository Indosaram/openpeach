import { describe, expect, test } from 'bun:test';
import { DeferredSDKRegistry } from '../src/deferred-sdk.ts';

type Outcome = 'pending' | 'resolved' | 'rejected';

function track(promise: Promise<unknown>): { outcome: () => Outcome; error: () => unknown } {
  let state: Outcome = 'pending';
  let reason: unknown = null;
  promise.then(
    () => {
      state = 'resolved';
    },
    (err: unknown) => {
      state = 'rejected';
      reason = err;
    }
  );
  return { outcome: () => state, error: () => reason };
}

/** Yields one macrotask, so every promise continuation already queued has run. */
function drainMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Registers an async leaf whose loader waits on external I/O until released. */
function registerGatedLeaf(registry: DeferredSDKRegistry, id: string): () => void {
  const gate = Promise.withResolvers<void>();
  registry.register({
    id,
    tier: 'deferred',
    byteSize: 1,
    loader: async () => {
      await gate.promise;
      return { leaf: id };
    },
  });
  return () => gate.resolve();
}

describe('DeferredSDKRegistry cyclic graphs never leave resolve() pending', () => {
  test('two concurrent resolves entering a cycle from different modules both reject', async () => {
    const registry = new DeferredSDKRegistry();
    const releaseLeaf = registerGatedLeaf(registry, 'Leaf');
    registry.register({ id: 'ModA', tier: 'deferred', byteSize: 1, dependencies: ['Leaf', 'ModB'], loader: () => ({ a: true }) });
    registry.register({ id: 'ModB', tier: 'deferred', byteSize: 1, dependencies: ['ModA'], loader: () => ({ b: true }) });

    const a = track(registry.resolve('ModA'));
    const b = track(registry.resolve('ModB'));
    releaseLeaf();
    await drainMicrotasks();

    expect({ a: a.outcome(), b: b.outcome() }).toEqual({ a: 'rejected', b: 'rejected' });
    expect(String(a.error())).toMatch(/cyclic dependency/i);
    expect(String(b.error())).toMatch(/cyclic dependency/i);
  });

  test('a cycle closed by a module registered while resolve() is in flight rejects', async () => {
    const registry = new DeferredSDKRegistry();
    const releaseLeaf = registerGatedLeaf(registry, 'ModC');
    registry.register({ id: 'ModA', tier: 'deferred', byteSize: 1, dependencies: ['ModC', 'ModX'], loader: () => ({ a: true }) });

    const a = track(registry.resolve('ModA'));
    registry.register({ id: 'ModX', tier: 'deferred', byteSize: 1, dependencies: ['ModA'], loader: () => ({ x: true }) });
    releaseLeaf();
    await drainMicrotasks();

    expect(a.outcome()).toBe('rejected');
    expect(String(a.error())).toMatch(/cyclic dependency detected \(ModA -> ModX -> ModA\)/);
  });

  test('a shared in-flight dependency without a cycle still resolves for every caller', async () => {
    const registry = new DeferredSDKRegistry();
    const releaseLeaf = registerGatedLeaf(registry, 'Leaf');
    registry.register({ id: 'ModA', tier: 'deferred', byteSize: 1, dependencies: ['Leaf'], loader: () => ({ a: true }) });
    registry.register({ id: 'ModB', tier: 'deferred', byteSize: 1, dependencies: ['ModA', 'Leaf'], loader: () => ({ b: true }) });

    const a = track(registry.resolve('ModA'));
    const b = track(registry.resolve('ModB'));
    releaseLeaf();
    await drainMicrotasks();

    expect({ a: a.outcome(), b: b.outcome() }).toEqual({ a: 'resolved', b: 'resolved' });
    expect(registry.getLoadOrder()).toEqual(['Leaf', 'ModA', 'ModB']);
  });
});
