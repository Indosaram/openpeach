import { describe, expect, test } from 'bun:test';
import { FrameLoop, renderEnvironmentForDevice, resolveDevicePreset, type RenderEnvironment } from '../src/index.ts';
import { createCounterApp } from '../../../examples/counter-app/app.ts';
import { createReactNativeApp } from '../../../examples/rn-app/app.ts';

function findByTestID(node: any, testID: string): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.testID === testID) return node;
  for (const child of node.children ?? []) {
    const hit = findByTestID(child, testID);
    if (hit) return hit;
  }
  return null;
}

describe('FrameLoop render environment', () => {
  test('renderRoot receives the active profile size, scale and safe area, and follows setDeviceProfile', () => {
    const seen: RenderEnvironment[] = [];
    const loop = new FrameLoop({
      renderRoot: (environment) => {
        seen.push(environment);
        return { type: 'View', testID: 'root', style: { width: environment.width, height: environment.height } };
      },
      profile: 'iphone-17-pro',
    });
    loop.step();
    expect(seen.at(-1)).toEqual(renderEnvironmentForDevice('iphone-17-pro'));

    loop.setDeviceProfile('pixel-9');
    expect(seen.at(-1)).toEqual(renderEnvironmentForDevice('pixel-9'));
  });

  for (const [name, create, rootID] of [
    ['counter-app', createCounterApp, 'app-root'],
    ['rn-app', createReactNativeApp, 'rn-app-root'],
  ] as const) {
    test(`${name} root fills the device screen and starts below its safe-area top`, () => {
      const app = create();
      const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
      for (const device of ['iphone-17-pro', 'pixel-9'] as const) {
        const preset = resolveDevicePreset(device);
        const scene = loop.setDeviceProfile(device).scene;
        const root = findByTestID(scene, rootID);
        // Layout rects are rounded to 2 decimals; pixel-9's logical size is fractional (1080 / 2.625).
        expect(root.modelRect.width).toBeCloseTo(preset.width, 2);
        expect(root.modelRect.height).toBeCloseTo(preset.height, 2);
        const firstChild = root.children[0];
        expect(firstChild.modelRect.y - root.modelRect.y).toBeCloseTo(preset.safeArea.top, 2);
      }
    });
  }
});
