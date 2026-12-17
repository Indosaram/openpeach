/**
 * @openpeach/react-native — Generic React Native Layout & Chrome Engine
 *
 * Delegates all Flexbox layout (proportional flex, justifyContent, alignItems,
 * hug-content rows/columns, optical SF Pro text measurement) directly to
 * `@openpeach/core`'s upgraded `computeLayout` and composes the shared iOS
 * status bar from `packages/core/src/ios-chrome.ts`.
 *
 * Zero app-specific layout hacks.
 */

import {
  computeLayout,
  type LayoutNode,
  type Rect,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import { buildIOSStatusBar } from '../../core/src/ios-chrome.ts';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import type { SceneNode } from './index.ts';

export interface ReactNativeLayoutOptions {
  width?: number;
  height?: number;
  backgroundColor?: string;
  statusBarStyle?: 'dark' | 'light' | 'none';
  boltCutoutColor?: string;
  screenTestID?: string;
}

/**
 * Lays out ANY React Native SceneTree into a complete iOS viewport `LayoutNode`
 * using the universal Flexbox engine in `@openpeach/core`.
 */
export function layoutReactNativeScene(
  sceneTree: SceneNode | SceneNodeInput,
  options: ReactNativeLayoutOptions = {}
): LayoutNode {
  const width = options.width ?? resolveDevicePreset().width;
  const height = options.height ?? resolveDevicePreset().height;
  const viewport: Rect = { x: 0, y: 0, width, height };
  const bg =
    options.backgroundColor ??
    (typeof sceneTree.style?.backgroundColor === 'string'
      ? sceneTree.style.backgroundColor
      : '#FFFFFF');
  const statusBarStyle = options.statusBarStyle ?? 'dark';

  const rootChildren: SceneNodeInput[] = [sceneTree as unknown as SceneNodeInput];
  if (statusBarStyle !== 'none') {
    rootChildren.push(
      buildIOSStatusBar({
        width,
        style: statusBarStyle,
        boltCutoutColor: options.boltCutoutColor ?? bg,
      })
    );
  }

  const rootInput: SceneNodeInput = {
    type: 'View',
    testID: options.screenTestID ?? 'openpeach-rn-screen',
    style: {
      width,
      height,
      backgroundColor: bg,
      overflow: 'hidden',
    },
    children: rootChildren,
  };

  return computeLayout(rootInput, viewport);
}
