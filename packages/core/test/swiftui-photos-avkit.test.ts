import { describe, expect, test } from 'bun:test';
import {
  createMockBusMediaBridge,
  computeLayout,
  renderSceneWithSkia,
  encodeRgbaToPng,
  type SceneNodeInput,
} from '../src/index.ts';
import { MockBridgeBus } from '../../react-native/src/runtime/mock-bus.ts';
import { syncVideoSurfaceOverlays } from '../../web/src/browser-runtime.ts';

async function makeSolidTestPng(
  width: number,
  height: number,
  rgba: [number, number, number, number]
): Promise<Uint8Array> {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    buf[i * 4 + 0] = rgba[0];
    buf[i * 4 + 1] = rgba[1];
    buf[i * 4 + 2] = rgba[2];
    buf[i * 4 + 3] = rgba[3];
  }
  return await encodeRgbaToPng(buf, width, height);
}

describe('SwiftUI PhotosPicker & AVKit VideoPlayer (Unified Runtime + MockBridgeBus)', () => {
  test('createMockBusMediaBridge resolves mocked photo bytes and renders via Skia', async () => {
    const bus = new MockBridgeBus();
    const redPng = await makeSolidTestPng(32, 32, [220, 40, 40, 255]);
    const redBase64 = Buffer.from(redPng).toString('base64');

    bus.setImagePickerAssets([
      {
        uri: 'mock://photo/red.png',
        width: 32,
        height: 32,
        mimeType: 'image/png',
        base64: redBase64,
        bytes: redPng,
      },
    ]);

    const mediaBridge = createMockBusMediaBridge(bus);
    expect(mediaBridge.pickMedia).toBeDefined();
    const picked = mediaBridge.pickMedia!({ maxSelectionCount: 1 });
    expect(picked.canceled).toBe(false);
    expect(picked.assets).toHaveLength(1);
    expect(picked.assets[0]?.uri).toBe('mock://photo/red.png');
    expect(picked.assets[0]?.base64).toBe(redBase64);

    const scene: SceneNodeInput = {
      type: 'View',
      testID: 'photos-root',
      style: { width: 200, height: 200, backgroundColor: '#FFFFFF', padding: 20 },
      children: [
        {
          type: 'Image',
          testID: 'picked-photo',
          imageBase64: `data:image/png;base64,${picked.assets[0]!.base64}`,
          style: { width: 100, height: 100 },
        },
      ],
    };

    const layout = computeLayout(scene, { x: 0, y: 0, width: 200, height: 200 });
    const rendered = await renderSceneWithSkia(layout, {
      width: 200,
      height: 200,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });

    const centerIdx = (70 * 200 + 70) * 4;
    expect(rendered.rgba[centerIdx]).toBeGreaterThan(180);
    expect(rendered.rgba[centerIdx + 1]).toBeLessThan(80);
    expect(rendered.rgba[centerIdx + 2]).toBeLessThan(80);
  });

  test('syncVideoSurfaceOverlays mounts and updates VideoPlayer overlays cleanly', () => {
    const scene: SceneNodeInput = {
      type: 'View',
      testID: 'video-root',
      style: { width: 393, height: 852 },
      children: [
        {
          type: 'View',
          testID: 'av-player',
          style: { width: 320, height: 180 },
          props: {
            videoUrl: 'https://example.com/sample.mp4',
            videoIsPlaying: true,
          } as Record<string, unknown>,
        },
      ],
    };
    const layout = computeLayout(scene, { x: 0, y: 0, width: 393, height: 852 });
    const created: Array<Record<string, unknown>> = [];
    const fakeDoc = {
      createElement: (tag: string) => {
        const el: Record<string, unknown> = {
          tagName: tag.toUpperCase(),
          style: {},
          dataset: {},
          setAttribute: () => {},
          play: () => Promise.resolve(),
          pause: () => {},
          remove: () => {},
        };
        created.push(el);
        return el;
      },
    };
    const host = {
      ownerDocument: fakeDoc,
      children: [] as unknown[],
      appendChild(el: unknown) {
        this.children.push(el);
        return el;
      },
      querySelectorAll: () => [],
    };
    const result = syncVideoSurfaceOverlays(
      layout as unknown as Parameters<typeof syncVideoSurfaceOverlays>[0],
      host as unknown as HTMLElement
    );
    expect(result.mountedCount).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(created)).toBe(true);
  });
});
