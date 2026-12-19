import { describe, expect, test } from 'bun:test';
import { GitHubDispatchClient } from '../src/github-dispatch-client.ts';

describe('GitHubDispatchClient.pollRunStatus abort', () => {
  test('aborting while the artifacts request is in flight rejects with AbortError and skips onUpdate', async () => {
    const { promise: artifactsStarted, resolve: markArtifactsStarted } = Promise.withResolvers<void>();
    const client = new GitHubDispatchClient({
      storage: null,
      fetchImpl: (input, init) => {
        const url = String(input);
        if (url.endsWith('/artifacts')) {
          // Real fetch rejects with AbortError once its signal aborts.
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            );
            markArtifactsStarted();
          });
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ id: 7, name: 'CI', status: 'completed', conclusion: 'success' }),
            { status: 200 }
          )
        );
      },
    });
    client.setToken('ghp_test_token');

    const controller = new AbortController();
    const updates: string[] = [];
    const poll = client.pollRunStatus({
      owner: 'o',
      repo: 'r',
      runId: 7,
      intervalMs: 0,
      includeArtifacts: true,
      signal: controller.signal,
      onUpdate: (run) => updates.push(run.status),
    });
    await artifactsStarted;
    controller.abort();

    const outcome = await poll.then(
      (run) => `resolved:${run.status}`,
      (err: unknown) => (err instanceof DOMException ? err.name : String(err))
    );
    expect(outcome).toBe('AbortError');
    expect(updates).toEqual([]);
  });
});
