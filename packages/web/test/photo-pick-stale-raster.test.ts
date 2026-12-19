import { afterEach, describe, expect, test } from 'bun:test';
import { createBrowserC3DemoRuntime } from '../src/browser-runtime.ts';
import { mockBridgeBus, resetMockBridgeBus } from '../../react-native/src/runtime/mock-bus.ts';

function drainMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class FakeImage {
  static readonly created = new Map<string, PromiseWithResolvers<FakeImage>>();
  static entry(uri: string): PromiseWithResolvers<FakeImage> {
    let entry = FakeImage.created.get(uri);
    if (!entry) {
      entry = Promise.withResolvers<FakeImage>();
      FakeImage.created.set(uri, entry);
    }
    return entry;
  }

  crossOrigin = '';
  uri = '';
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(uri: string) {
    this.uri = uri;
    FakeImage.entry(uri).resolve(this);
  }
}

describe('C3 demo runtime image picker staleness', () => {
  const g = globalThis as Record<string, unknown>;
  const savedDocument = g.document;
  const savedImage = g.Image;

  afterEach(() => {
    g.document = savedDocument;
    g.Image = savedImage;
    FakeImage.created.clear();
    resetMockBridgeBus();
  });

  test('a slower earlier pick must not overwrite the newer picked photo', async () => {
    resetMockBridgeBus();
    const runtime = await createBrowserC3DemoRuntime();

    // Image decoding is the browser I/O boundary: the test fires each Image's onload.
    g.Image = FakeImage;
    g.document = {
      createElement: () => {
        let drawnUri = '';
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: (img: FakeImage) => {
              drawnUri = img.uri;
            },
          }),
          toDataURL: () => `data:image/png;base64,${'x'.repeat(200)}${encodeURIComponent(drawnUri)}`,
        };
      },
    };

    const uriA = 'data:image/svg+xml,%3Csvg%3EA%3C/svg%3E';
    const uriB = 'data:image/svg+xml,%3Csvg%3EB%3C/svg%3E';

    mockBridgeBus.setImagePickerAssets([{ uri: uriA, width: 10, height: 10, fileName: 'a.svg' }]);
    const imageA = await FakeImage.entry(uriA).promise;
    mockBridgeBus.setImagePickerAssets([{ uri: uriB, width: 10, height: 10, fileName: 'b.svg' }]);
    const imageB = await FakeImage.entry(uriB).promise;

    imageB.onload?.();
    await drainMicrotasks();
    const afterB = runtime.render().state;
    expect(afterB.pickedImageUri).toBe(uriB);

    imageA.onload?.();
    await drainMicrotasks();
    const final = runtime.render().state;

    expect(final.pickedImageUri).toBe(uriB);
    expect(final.pickedImageHash).toBe(afterB.pickedImageHash);
    runtime.dispose();
  });
});
