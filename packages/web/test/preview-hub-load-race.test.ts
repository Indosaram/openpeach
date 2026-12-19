import { describe, expect, test } from 'bun:test';
import { PreviewHubController } from '../src/preview-hub-controller.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeManifestResponse(previewId: string, updatedAt: string): Response {
  return new Response(
    JSON.stringify({
      version: 1,
      updatedAt,
      previews: [
        {
          previewId,
          project: 'demo',
          branch: previewId,
          framework: 'react-native',
          device: 'iphone-17-pro',
          url: `https://example.com/${previewId}`,
          updatedAt,
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('PreviewHubController concurrent load() invariants', () => {
  test('stale earlier load() resolving after a newer load() must not overwrite fresher previews or error state', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let callCount = 0;

    const controller = new PreviewHubController({
      manifestUrl: 'https://example.com/previews.json',
      fetchImpl: () => {
        callCount += 1;
        return callCount === 1 ? first.promise : second.promise;
      },
    });

    const load1 = controller.load();
    const load2 = controller.load();

    second.resolve(makeManifestResponse('fresh-v2', '2026-12-19T12:00:00Z'));
    await load2;
    expect(controller.getState().previews.map((p) => p.previewId)).toEqual(['fresh-v2']);
    expect(controller.getState().loading).toBe(false);

    // Earlier load fails (or returns stale data) after load2 already succeeded
    first.resolve(new Response('Not Found', { status: 500 }));
    await load1;

    expect(controller.getState().available).toBe(true);
    expect(controller.getState().error).toBeNull();
    expect(controller.getState().previews.map((p) => p.previewId)).toEqual(['fresh-v2']);
  });
});
