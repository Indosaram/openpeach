import { describe, expect, test } from 'bun:test';
import { normalizeBridgeRootScene } from '../src/bridge-scene.ts';
import { resolveDevicePreset, VALID_DEVICE_PRESET_IDS } from '../../core/src/index.ts';

describe('normalizeBridgeRootScene', () => {
  test('fills the active device viewport and clears its top safe area for every preset', () => {
    for (const id of VALID_DEVICE_PRESET_IDS) {
      const device = resolveDevicePreset(id);
      const scene = normalizeBridgeRootScene({ type: 'View' }, '#E9EEF8', device);
      expect(scene.style.width).toBe(device.width);
      expect(scene.style.height).toBe(device.height);
      expect(scene.style.paddingTop).toBe(device.safeArea.top);
      expect(scene.style.backgroundColor).toBe('#E9EEF8');
      expect(scene.children).toEqual([]);
    }
  });

  test('raises a uniform padding that is smaller than the top inset, keeps larger or explicit ones', () => {
    const device = resolveDevicePreset('iphone-17-pro');
    const inset = device.safeArea.top;

    const small = normalizeBridgeRootScene({ type: 'View', style: { padding: inset - 1 } }, '#000', device);
    expect(small.style.paddingTop).toBe(inset);

    const large = normalizeBridgeRootScene({ type: 'View', style: { padding: inset + 1 } }, '#000', device);
    expect(large.style.paddingTop).toBeUndefined();

    const explicit = normalizeBridgeRootScene({ type: 'View', style: { paddingTop: 3, width: 10 } }, '#000', device);
    expect(explicit.style.paddingTop).toBe(3);
    expect(explicit.style.width).toBe(10);
  });

  test('rejects non-object payloads', () => {
    expect(() => normalizeBridgeRootScene(null, '#000', resolveDevicePreset('iphone-17-pro'))).toThrow(
      'Bridge scene payload must be a JSON object.'
    );
  });
});
