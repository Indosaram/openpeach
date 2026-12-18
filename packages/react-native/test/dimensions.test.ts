import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { DEFAULT_DEVICE_PRESET_ID, resolveDevicePreset } from '../../core/src/device-presets.ts';
import {
  Dimensions,
  Text,
  getDynamicTypeScale,
  setDynamicTypeScale,
  setWindowDimensions,
  useWindowDimensions,
} from '../src/index.ts';
import { createFabricRoot as createOpenPeachRoot, flushFabricSync as flushSync } from '../src/fabric-renderer.ts';

const defaultPreset = resolveDevicePreset(DEFAULT_DEVICE_PRESET_ID);
const initialTypeScale = getDynamicTypeScale();

// Dimensions is process-global and other test files mount roots for other devices.
function resetWindow() {
  setWindowDimensions(defaultPreset);
  setDynamicTypeScale(initialTypeScale);
}
beforeEach(resetWindow);
afterEach(resetWindow);

function findText(node: any): string | null {
  if (!node || typeof node !== 'object') return null;
  if (typeof node.text === 'string') return node.text;
  for (const child of node.children ?? []) {
    const hit = findText(child);
    if (hit !== null) return hit;
  }
  return null;
}

function SizeProbe() {
  const { width, height, scale, fontScale } = useWindowDimensions();
  return React.createElement(Text as any, { testID: 'size' }, `${width}x${height}@${scale}/${fontScale}`);
}

describe('Dimensions and useWindowDimensions', () => {
  test('report the default device until a root is created for another device', () => {
    expect(Dimensions.get('window')).toEqual({
      width: defaultPreset.width,
      height: defaultPreset.height,
      scale: defaultPreset.scale,
      fontScale: getDynamicTypeScale(),
    });
    expect(Dimensions.get('screen')).toEqual(Dimensions.get('window'));

    const tablet = resolveDevicePreset('ipad-pro-11');
    const root = createOpenPeachRoot({ window: tablet });
    expect(Dimensions.get('window')).toMatchObject({ width: tablet.width, height: tablet.height, scale: tablet.scale });
    root.unmount();
  });

  test('notify change listeners and re-render useWindowDimensions on device and Dynamic Type changes', () => {
    const events: number[] = [];
    const sub = Dimensions.addEventListener('change', ({ window }) => events.push(window.width));

    const root = createOpenPeachRoot({ window: defaultPreset });
    flushSync(() => {
      root.render(React.createElement(SizeProbe));
    });
    expect(findText(root.getSceneTree())).toBe(
      `${defaultPreset.width}x${defaultPreset.height}@${defaultPreset.scale}/${getDynamicTypeScale()}`
    );

    const pixel = resolveDevicePreset('pixel-9');
    flushSync(() => {
      setWindowDimensions(pixel);
    });
    expect(events).toEqual([pixel.width]);
    expect(findText(root.getSceneTree())).toBe(`${pixel.width}x${pixel.height}@${pixel.scale}/${getDynamicTypeScale()}`);

    flushSync(() => {
      setDynamicTypeScale(1.25);
    });
    expect(findText(root.getSceneTree())).toBe(`${pixel.width}x${pixel.height}@${pixel.scale}/1.25`);

    sub.remove();
    setWindowDimensions(defaultPreset);
    expect(events).toEqual([pixel.width]);
    root.unmount();
  });
});
