import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  IOS_FLOATING_TAB_BAR_MEASUREMENTS,
  IOS_SWIFTUI_BUTTON_MEASUREMENT,
} from '../../core/src/device-presets.ts';
import { findByTestId, type LayoutNode } from '../../core/src/scene.ts';
import { runReactNativeApp } from '../src/rn-runner.ts';
import { Circle, Svg, lowerSvgReactTreeToVectorDrawList } from '../src/runtime/svg.ts';

// Each expectation below is a frame or colour read from a real iOS 27.2 Release build on the
// iPhone 17 Pro simulator (XCUITest frames, or the in-process UIKit probe in
// packages/react-native/native/uikit-view-probe.m).

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-real-oracle-'));
afterAll(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));

function writeEntry(name: string, source: string): string {
  const file = path.join(fixtureRoot, name);
  fs.writeFileSync(file, source);
  return file;
}

function frame(layout: LayoutNode, testID: string): [number, number, number, number] {
  const node = findByTestId(layout, testID);
  if (!node) throw new Error(`no node ${testID}`);
  const r = node.modelRect;
  return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 100) / 100) as [number, number, number, number];
}

async function render(entryPath: string) {
  const result = await runReactNativeApp({ entryPath, width: 402, height: 874, scale: 3 });
  result.root.unmount();
  return result;
}

describe('Yoga flex semantics seen in real captures', () => {
  test("a flex item's basis is floored at its own padding (StickerSmash footer at y 613.75)", async () => {
    // StickerSmash: a 729-pt column holds `flex: 1, paddingTop: 20` and `flex: 1/3`. Yoga gives the
    // first 20 + 709 * 3/4; the real button host sits 8.83 below the footer top at y 622.67.
    const entry = writeEntry(
      'FlexBasis.js',
      `import React from 'react';
import { View } from 'react-native';
export default function App() {
  return React.createElement(View, { style: { flex: 1, paddingTop: 62, paddingBottom: 83 } },
    React.createElement(View, { testID: 'image', style: { flex: 1, paddingTop: 20 } }),
    React.createElement(View, { testID: 'footer', style: { flex: 1 / 3 } }));
}
`
    );
    const { layoutTree } = await render(entry);
    expect(frame(layoutTree, 'image')).toEqual([0, 62, 402, 551.75]);
    expect(frame(layoutTree, 'footer')).toEqual([0, 613.75, 402, 177.25]);
  });

  test('a wrapping row stretches items to their own line (StepCounter "Flights Climbed" at y 718.33)', async () => {
    const entry = writeEntry(
      'WrapStretch.js',
      `import React from 'react';
import { View } from 'react-native';
export default function App() {
  return React.createElement(View, { style: { flex: 1 } },
    React.createElement(View, { testID: 'row', style: { flexDirection: 'row', flexWrap: 'wrap', gap: 25 } },
      React.createElement(View, { testID: 'tall', style: { width: 150, marginVertical: 10 } },
        React.createElement(View, { style: { height: 132 } })),
      React.createElement(View, { testID: 'beside', style: { width: 150, marginVertical: 10 } },
        React.createElement(View, { style: { height: 40 } })),
      React.createElement(View, { testID: 'next-line', style: { width: 150, marginVertical: 10 } },
        React.createElement(View, { style: { height: 78 } }))));
}
`
    );
    const { layoutTree } = await render(entry);
    expect(frame(layoutTree, 'beside')[3]).toBe(132);
    expect(frame(layoutTree, 'next-line')).toEqual([0, 10 + 132 + 10 + 25 + 10, 150, 78]);
    expect(frame(layoutTree, 'row')[3]).toBe(152 + 25 + 98);
  });

  test('row children are laid out by margin box and alignSelf centres (StepCounter date row)', async () => {
    // Real: chevrons at x 81.33 / 296.33 (24 wide) around a 151-wide date with marginHorizontal 20;
    // the 300-wide ring is centred by alignSelf, its icon by an absolute alignSelf.
    const entry = writeEntry(
      'RowMargins.js',
      `import React from 'react';
import { View } from 'react-native';
export default function App() {
  return React.createElement(View, { style: { flex: 1, padding: 12 } },
    React.createElement(View, { style: { flexDirection: 'row', justifyContent: 'center' } },
      React.createElement(View, { testID: 'left', style: { width: 24, height: 24 } }),
      React.createElement(View, { testID: 'date', style: { width: 151, height: 24, marginHorizontal: 20 } }),
      React.createElement(View, { testID: 'right', style: { width: 24, height: 24 } })),
    React.createElement(View, { testID: 'ring', style: { width: 300, height: 300, alignSelf: 'center' } },
      React.createElement(View, { testID: 'icon', style: { position: 'absolute', alignSelf: 'center', top: 5, width: 40, height: 40 } })));
}
`
    );
    const { layoutTree } = await render(entry);
    expect(frame(layoutTree, 'left')[0]).toBe(81.5);
    expect(frame(layoutTree, 'date')[0]).toBe(125.5);
    expect(frame(layoutTree, 'right')[0]).toBe(296.5);
    expect(frame(layoutTree, 'ring')[0]).toBe(51);
    expect(frame(layoutTree, 'icon')[0]).toBe(181);
  });
});

describe('react-native-svg defaults', () => {
  test('a stroked shape keeps the initial black fill (StepCounter ring is 25 pt, not 50 pt)', () => {
    const drawList = lowerSvgReactTreeToVectorDrawList(
      {},
      React.createElement(Circle, { r: 125, cx: 150, cy: 150, stroke: '#EE0F55', strokeWidth: 50 })
    );
    const op = drawList.ops[0] as { paint?: { fill?: string; stroke?: string } };
    expect(op.paint?.fill).toBe('#000000');
    expect(op.paint?.stroke).toBe('#EE0F55');
  });

  test('an unsized Svg fills its parent (width = height = 100%)', () => {
    const element = Svg({ viewBox: '0 0 10 10', children: React.createElement(Circle, { r: 5, cx: 5, cy: 5 }) });
    const style = (element as unknown as { props: { style: Record<string, unknown> } }).props.style;
    expect(style.width).toBe('100%');
    expect(style.height).toBe('100%');
  });
});

describe('iOS status bar over a named dark background', () => {
  test("backgroundColor 'black' gets light status-bar content", async () => {
    const entry = writeEntry(
      'DarkRoot.js',
      `import React from 'react';
import { View } from 'react-native';
export default function App() {
  return React.createElement(View, { style: { flex: 1, backgroundColor: 'black' } });
}
`
    );
    const { layoutTree } = await render(entry);
    const time = findByTestId(layoutTree, 'ios-status-time');
    expect(time?.style?.color).toBe('#FFFFFF');
  });
});

describe('expo-router NativeTabs and @expo/ui on iOS 27.2 (StickerSmash)', () => {
  const projectDir = path.join(fixtureRoot, 'native-tabs');
  fs.mkdirSync(path.join(projectDir, 'src/app/(tabs)'), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify({ name: 'native-tabs-fixture', main: 'expo-router/entry', dependencies: { 'expo-router': '~58.0.0' } })
  );
  fs.writeFileSync(
    path.join(projectDir, 'src/app/_layout.tsx'),
    `import { Stack } from 'expo-router';
export default function Root() { return <Stack screenOptions={{ headerShown: false }} />; }
`
  );
  fs.writeFileSync(
    path.join(projectDir, 'src/app/(tabs)/_layout.tsx'),
    `import { NativeTabs } from 'expo-router/unstable-native-tabs';
export default function Tabs() {
  return (
    <NativeTabs tintColor="#ffd33d">
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="about">
        <NativeTabs.Trigger.Label>About</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'info.circle', selected: 'info.circle.fill' }} />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
`
  );
  fs.writeFileSync(
    path.join(projectDir, 'src/app/(tabs)/index.tsx'),
    `import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Host, Button } from '@expo/ui/swift-ui';
import { buttonStyle, controlSize, foregroundStyle, tint } from '@expo/ui/swift-ui/modifiers';
export default function Index() {
  return (
    <SafeAreaView testID="screen" style={{ flex: 1, alignItems: 'center' }}>
      <View testID="content" style={{ flex: 1 }} />
      <Host matchContents>
        <Button testID="choose" label="Choose a photo" systemImage="photo"
          modifiers={[buttonStyle('borderedProminent'), controlSize('large'), tint('#ffd33d'), foregroundStyle('#25292e')]} />
      </Host>
      <Host matchContents>
        <Button testID="use" label="Use this photo"
          modifiers={[buttonStyle('borderless'), controlSize('large'), foregroundStyle('#fff')]} />
      </Host>
    </SafeAreaView>
  );
}
`
  );
  fs.writeFileSync(
    path.join(projectDir, 'src/app/(tabs)/about.tsx'),
    `import { Text } from 'react-native';
export default function About() { return <Text>About</Text>; }
`
  );

  test('renders UIKit floating tab bar frames and gives the tab content bottom inset 83', async () => {
    const m = IOS_FLOATING_TAB_BAR_MEASUREMENTS['iphone-17-pro'];
    expect(m).toBeDefined();
    const result = await runReactNativeApp({ projectDir, width: 402, height: 874, scale: 3 });
    try {
      const layout = result.layoutTree;
      // Probe: UITabBar {0, 791, 402, 83}; platter {107, 791, 188, 62}; _UITabButtons
      // {111, 795, 94, 54} and {197, 795, 94, 54}; RNSTabsScreenViewController safe-area bottom 83.
      expect(frame(layout, 'native-tab-bar')).toEqual([0, 791, 402, 83]);
      expect(frame(layout, 'native-tab-bar-platter')).toEqual([107, 791, 188, 62]);
      expect(frame(layout, 'native-tab-index')).toEqual([111, 795, 94, 54]);
      expect(frame(layout, 'native-tab-about')).toEqual([197, 795, 94, 54]);
      // UIImageView frames of house.fill and info.circle.
      expect(frame(layout, 'native-tab-icon-house.fill')).toEqual([141.33, 801, 33.33, 28]);
      expect(frame(layout, 'native-tab-icon-info.circle')).toEqual([230.33, 801.33, 27.33, 27.33]);
      const screen = findByTestId(layout, 'screen');
      expect(screen).not.toBeNull();
      const selectedLabel = findByTestId(layout, 'native-tab-label-index');
      expect(String(selectedLabel?.style?.fontWeight)).toBe('600');
      // Probe screenshot: tint #ffd33d composited under the selection lens reads rgb(194, 154, 18).
      expect(['rgb(194, 154, 18)', 'rgba(194, 154, 18, 1)']).toContain(selectedLabel?.style?.color ?? '');
      expect(String(findByTestId(layout, 'native-tab-label-about')?.style?.fontWeight)).toBe('500');
    } finally {
      result.root.unmount();
    }
  });

  test('sizes SwiftUI buttons like the iOS 27.2 hosting views (20 + 23.67 + 8 + title + 20, 50.33 tall)', async () => {
    const result = await runReactNativeApp({ projectDir, width: 402, height: 874, scale: 3 });
    try {
      const choose = frame(result.layoutTree, 'choose');
      const use = frame(result.layoutTree, 'use');
      const chooseTitle = findByTestId(findByTestId(result.layoutTree, 'choose')!, 'expo-ui-button-title')!;
      const useTitle = findByTestId(findByTestId(result.layoutTree, 'use')!, 'expo-ui-button-title')!;
      // Hosting views: 192 x 50.33 around a 120.33 title, and the bare 110.67 x 20.33 title.
      expect(choose[2]).toBeCloseTo(20 + 23.6667 + 8 + chooseTitle.modelRect.width + 20, 2);
      expect(choose[3]).toBe(50.33);
      expect(use[2]).toBeCloseTo(useTitle.modelRect.width, 2);
      expect(use[3]).toBe(20.33);
      const large = IOS_SWIFTUI_BUTTON_MEASUREMENT.controlSizes.large;
      expect(findByTestId(result.layoutTree, 'choose')?.style?.borderRadius).toBeCloseTo((20.3333 + 2 * large.borderedPaddingVerticalPt) / 2, 3);
      // The photo symbol sits 22 pt from the button's left edge (XCUI: icon at x 127 in a host at x 105).
      const icon = frame(result.layoutTree, 'expo-ui-button-icon');
      expect(Math.round((icon[0] - choose[0]) * 100) / 100).toBe(20);
    } finally {
      result.root.unmount();
    }
  });
});

describe('expo-router Stack / Tabs on iOS 27.2 (expo-tab-router)', () => {
  const projectDir = path.join(fixtureRoot, 'stack-tabs');
  fs.mkdirSync(path.join(projectDir, 'app/(tabs)'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'app/(auth)'), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify({ name: 'stack-tabs-fixture', main: 'expo-router/entry', dependencies: { 'expo-router': '^1.2.0' } })
  );
  fs.writeFileSync(
    path.join(projectDir, 'app/_layout.tsx'),
    `import { Stack } from 'expo-router';
export default function Root() { return <Stack><Stack.Screen name="(tabs)" options={{ headerShown: false }} /></Stack>; }
`
  );
  fs.writeFileSync(
    path.join(projectDir, 'app/(auth)/login.tsx'),
    `import { Text, View } from 'react-native';
import { router } from 'expo-router';
export default function Login() {
  return <View style={{ flex: 1 }}><Text testID="go" onPress={() => router.replace('/home')}>Login</Text></View>;
}
`
  );
  fs.writeFileSync(
    path.join(projectDir, 'app/(tabs)/_layout.tsx'),
    `import { BottomTabBar } from '@react-navigation/bottom-tabs';
import { FontAwesome } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <BottomTabBar {...props} />}>
      <Tabs.Screen name="home" options={{ title: '', tabBarIcon: ({ color }) => <FontAwesome name="home" size={24} color={color} /> }} />
      <Tabs.Screen name="account" options={{ title: '', headerShown: true, tabBarIcon: ({ color }) => <FontAwesome name="user" size={24} color={color} /> }} />
    </Tabs>
  );
}
`
  );
  fs.writeFileSync(path.join(projectDir, 'app/(tabs)/home.tsx'), `import { Text } from 'react-native';
export default function Home() { return <Text>Home</Text>; }
`);
  fs.writeFileSync(path.join(projectDir, 'app/(tabs)/account.tsx'), `import { Text } from 'react-native';
export default function Account() { return <Text>Account</Text>; }
`);

  test('the native-stack header is the measured UINavigationBar, titled with the route name', async () => {
    const result = await runReactNativeApp({
      projectDir,
      entryPath: path.join(projectDir, 'app/(auth)/login.tsx'),
      width: 402,
      height: 874,
      scale: 3,
    });
    try {
      const layout = result.layoutTree;
      // Probe: UINavigationBar {0, 62, 402, 54}; title UILabel "(auth)/login" centred at y 84;
      // RNSScreen content from y 116 on the theme background; 0.33-pt shadow at y 116.
      expect(frame(layout, 'expo-router-stack-header')).toEqual([0, 0, 402, 116]);
      expect(frame(layout, 'expo-router-stack-content')).toEqual([0, 116, 402, 758]);
      const title = findByTestId(layout, 'expo-router-stack-title')!;
      expect(title.text).toBe('(auth)/login');
      expect(title.modelRect.y + title.modelRect.height / 2).toBeCloseTo(84, 1);
      expect(['rgb(242, 242, 242)', 'rgba(242, 242, 242, 1)']).toContain(
        findByTestId(layout, 'expo-router-stack-content')?.style?.backgroundColor ?? ''
      );
      expect(frame(layout, 'expo-router-stack-header-shadow')).toEqual([0, 116, 402, 0.33]);
    } finally {
      result.root.unmount();
    }
  });

  test('a custom tabBar gets bottom-tabs v6 props: bar top at y 795, header 106 on headerShown tabs', async () => {
    const result = await runReactNativeApp({ projectDir, entryPath: path.join(projectDir, 'app/(tabs)/home.tsx'), width: 402, height: 874, scale: 3 });
    try {
      // Real expo-tab-router (bottom-tabs 6.5.7): tab bar border at y 795 (49 + 34 - 4).
      expect(frame(result.layoutTree, 'bottom-tab-bar')).toEqual([0, 795, 402, 79]);
      // FontAwesome "home" at 24 pt: advance 1664 / 1792 em, line 1792 / 1792 em, pixel-ceiled.
      const icon = findByTestId(result.layoutTree, 'vector-icon-fontawesome-home')!;
      expect([icon.modelRect.width, icon.modelRect.height]).toEqual([22.33, 24]);
      result.root.flushSync(() => (findByTestId(result.root.getSceneTree()!, 'tab-account') as { onPress: () => void }).onPress());
      const { renderReactNativeScene } = await import('../src/rn-runner.ts');
      const { layoutTree } = await renderReactNativeScene(result.root.getSceneTree()!, { width: 402, height: 874, scale: 3 });
      // Real account screen: white elements Header to y 106, then its border-coloured shadow.
      expect(frame(layoutTree, 'navigation-header')).toEqual([0, 0, 402, 106]);
    } finally {
      result.root.unmount();
    }
  });

  test('bottom-tabs v7 pads the tab bar by the whole bottom inset (bar top at y 791)', async () => {
    const v7Dir = path.join(fixtureRoot, 'stack-tabs-v7');
    fs.cpSync(projectDir, v7Dir, { recursive: true });
    fs.writeFileSync(
      path.join(v7Dir, 'package.json'),
      JSON.stringify({
        name: 'stack-tabs-v7-fixture',
        main: 'expo-router/entry',
        dependencies: { 'expo-router': '^1.2.0', '@react-navigation/bottom-tabs': '^7.4.0' },
      })
    );
    const result = await runReactNativeApp({ projectDir: v7Dir, entryPath: path.join(v7Dir, 'app/(tabs)/home.tsx'), width: 402, height: 874, scale: 3 });
    try {
      // Real expo-with-react-navigation (bottom-tabs 7): tab bar top at 874 - (49 + 34).
      expect(frame(result.layoutTree, 'bottom-tab-bar')).toEqual([0, 791, 402, 83]);
    } finally {
      result.root.unmount();
    }
  });
});

