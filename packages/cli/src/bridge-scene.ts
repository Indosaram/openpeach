/**
 * Normalizes the root of a Scene IR payload emitted by the native Swift / Kotlin
 * bridges so it fills the active device viewport and clears its top safe area.
 */

import type { DevicePreset } from '../../core/src/index.ts';

export function normalizeBridgeRootScene(
  rawScene: any,
  fallbackBg: string,
  device: Pick<DevicePreset, 'width' | 'height' | 'safeArea'>
): any {
  if (!rawScene || typeof rawScene !== 'object') {
    throw new Error('Bridge scene payload must be a JSON object.');
  }
  const style = rawScene.style && typeof rawScene.style === 'object' ? { ...rawScene.style } : {};
  if (style.width == null) style.width = device.width;
  if (style.height == null) style.height = device.height;
  // Content must start below the status bar / Dynamic Island: a root without an explicit
  // top padding (or with a uniform padding smaller than the inset) gets the device's top safe-area inset.
  const topInset = device.safeArea.top;
  if (style.paddingTop == null && style.padding == null) {
    style.paddingTop = topInset;
  } else if (style.paddingTop == null && typeof style.padding === 'number' && style.padding < topInset) {
    style.paddingTop = topInset;
  }
  if (!style.backgroundColor) {
    style.backgroundColor = fallbackBg;
  }
  return {
    ...rawScene,
    style,
    children: Array.isArray(rawScene.children) ? rawScene.children : [],
  };
}
