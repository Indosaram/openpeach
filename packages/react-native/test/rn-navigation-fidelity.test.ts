import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { DEVICE_PRESETS } from '../../core/src/device-presets.ts';
import { findByTestId, type LayoutNode } from '../../core/src/scene.ts';
import { runReactNativeApp } from '../src/rn-runner.ts';

const preset = DEVICE_PRESETS['iphone-17-pro'];
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rn-nav-fidelity-'));
fs.writeFileSync(
  path.join(fixtureDir, 'package.json'),
  JSON.stringify({ name: 'rn-nav-fidelity', main: 'Tabs.js', dependencies: { 'react-native': '*' } })
);

function writeFixture(name: string, source: string): string {
  const entry = path.join(fixtureDir, name);
  fs.writeFileSync(entry, source);
  return entry;
}

const marginGapEntry = writeFixture(
  'MarginGap.js',
  `import React from 'react';
import { View } from 'react-native';
export default function App() {
  return React.createElement(
    View,
    { style: { flex: 1, gap: 16 } },
    React.createElement(View, { testID: 'first', style: { height: 40, marginBottom: 8 } }),
    React.createElement(View, { testID: 'second', style: { height: 40 } })
  );
}
`
);

const tabsEntry = writeFixture(
  'Tabs.js',
  `import React from 'react';
import { Text } from 'react-native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createStaticNavigation, DefaultTheme } from '@react-navigation/native';
const Screen = () => React.createElement(Text, null, 'screen');
const Tabs = createBottomTabNavigator({
  screens: {
    Home: { screen: Screen },
    Explore: { screen: Screen },
  },
});
const Navigation = createStaticNavigation(Tabs);
export default function App() {
  return React.createElement(Navigation, { theme: DefaultTheme });
}
`
);

function findText(node: LayoutNode, text: string): LayoutNode | undefined {
  if (node.type === 'Text' && node.text === text) return node;
  for (const child of node.children) {
    const hit = findText(child, text);
    if (hit) return hit;
  }
  return undefined;
}

afterAll(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
});

// HelloWave (expo with-react-navigation): an auto-height wrapper whose only child has a negative
// marginTop, centred in a row next to a taller sibling.
const negativeMarginEntry = writeFixture(
  'NegativeMargin.js',
  `import React from 'react';
import { View } from 'react-native';
export default function App() {
  return React.createElement(
    View,
    { style: { flex: 1 } },
    React.createElement(
      View,
      { testID: 'row', style: { flexDirection: 'row', alignItems: 'center', gap: 8 } },
      React.createElement(View, { testID: 'title', style: { width: 100, height: 32 } }),
      React.createElement(
        View,
        { testID: 'wave' },
        React.createElement(View, { testID: 'emoji', style: { width: 29, height: 32, marginTop: -6 } })
      )
    )
  );
}
`
);

describe('React Native layout and React Navigation fidelity', () => {
  test('a column gap adds to the margins between children (Yoga)', async () => {
    const result = await runReactNativeApp({
      entryPath: marginGapEntry,
      width: preset.width,
      height: preset.height,
      scale: 1,
      includeStatusBar: false,
    });
    try {
      const first = findByTestId(result.layoutTree, 'first')!;
      const second = findByTestId(result.layoutTree, 'second')!;
      expect(second.modelRect.y - (first.modelRect.y + first.modelRect.height)).toBe(8 + 16);
    } finally {
      result.root.unmount();
    }
  });

  test('a negative marginTop shrinks its auto-height parent and offsets the child (Yoga)', async () => {
    const result = await runReactNativeApp({
      entryPath: negativeMarginEntry,
      width: preset.width,
      height: preset.height,
      scale: 1,
      includeStatusBar: false,
    });
    try {
      const row = findByTestId(result.layoutTree, 'row')!;
      const wave = findByTestId(result.layoutTree, 'wave')!;
      const emoji = findByTestId(result.layoutTree, 'emoji')!;
      // Yoga: wrapper height = child margin box = 32 - 6; centred in the 32pt row; child at -6.
      expect(row.modelRect.height).toBe(32);
      expect(wave.modelRect.height).toBe(32 - 6);
      expect(wave.modelRect.y - row.modelRect.y).toBe((32 - (32 - 6)) / 2);
      expect(emoji.modelRect.y - wave.modelRect.y).toBe(-6);
    } finally {
      result.root.unmount();
    }
  });

  test('createBottomTabNavigator draws the React Navigation UIKit tab bar', async () => {
    const result = await runReactNativeApp({
      entryPath: tabsEntry,
      width: preset.width,
      height: preset.height,
      scale: preset.scale,
      includeStatusBar: false,
    });
    try {
      // @react-navigation/bottom-tabs: TABBAR_HEIGHT_UIKIT (49) + bottom safe-area inset, full width,
      // hairline top border in theme.colors.border.
      const bar = findByTestId(result.layoutTree, 'bottom-tab-bar')!;
      expect(bar.modelRect.height).toBe(49 + preset.safeArea.bottom);
      expect(bar.modelRect.width).toBe(preset.width);
      expect(bar.modelRect.y + bar.modelRect.height).toBe(preset.height);
      expect(bar.style?.borderTopWidth).toBe(1 / preset.scale);
      expect(['rgb(216, 216, 216)', 'rgba(216, 216, 216, 1)']).toContain(bar.style?.borderColor ?? '');

      // Labels: fontSize 10, theme fonts.medium; inactive tint = Color(text).mix(Color(card), 0.5).
      const home = findText(result.layoutTree, 'Home')!;
      const explore = findText(result.layoutTree, 'Explore')!;
      expect(home.style?.fontSize).toBe(10);
      expect(String(home.style?.fontWeight)).toBe('500');
      expect(['rgb(0, 122, 255)', 'rgba(0, 122, 255, 1)']).toContain(home.style?.color ?? '');
      const mixed = [28, 28, 30].map((text, i) => Math.round((text + [255, 255, 255][i]!) / 2));
      const mixedHex = '#' + mixed.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
      const mixedRgba = `rgba(${mixed[0]}, ${mixed[1]}, ${mixed[2]}, 1)`;
      expect([mixedHex, mixedRgba]).toContain(explore.style?.color ?? '');
    } finally {
      result.root.unmount();
    }
  });
});
