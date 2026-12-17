import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { Component, useEffect, useState, useSyncExternalStore } from 'react';
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SAFE_AREA_INSETS,
  FlatList,
  Image,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  bundleReactNativeApp,
  flushSync,
  renderRoot,
  runReactNativeApp,
  type SceneNode,
} from '../src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const BLANK_APP_ENTRY = path.join(REPO_ROOT, 'external-apps/expo-examples/blank/App.js');
const EXPO_TS_ENTRY = path.join(REPO_ROOT, 'external-apps/expo-typescript-starter/App.tsx');
const RN_CALC_ENTRY = path.join(REPO_ROOT, 'external-apps/react-native-calculator/App.js');

function findNode(
  node: SceneNode | null | undefined,
  predicate: (n: SceneNode) => boolean
): SceneNode | null {
  if (!node) return null;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  return null;
}

describe('Todo 2: Real React + react-reconciler migration (primitives, bundler, rn-runner)', () => {
  test('all 10 RN primitives work BOTH via renderRoot (React Fiber) and direct SceneNode callers', () => {
    // 1. Direct SceneNode mode (backward compatibility)
    const directTree = SafeAreaView(
      { testID: 'direct-safe' },
      StatusBar({ barStyle: 'dark-content' }),
      View(
        { testID: 'direct-view' },
        Text('Direct Text', { testID: 'direct-text' }),
        Image({ testID: 'direct-img', source: { uri: '/tmp/a.png' }, contentFit: 'contain' }),
        TextInput({ testID: 'direct-input', value: 0, placeholder: 'Num' }),
        TouchableOpacity({ testID: 'direct-touch' }, Text('Touch')),
        Pressable({ testID: 'direct-press', pressed: true, style: ({ pressed }) => ({ opacity: pressed ? 0.5 : 1 }) }, Text('Press')),
        ScrollView({ testID: 'direct-scroll', horizontal: true }, Text('ScrollItem')),
        FlatList({
          testID: 'direct-flat',
          data: ['a', 'b'],
          keyExtractor: (x) => x,
          renderItem: ({ item }) => Text(item),
        })
      )
    );
    expect(directTree.type).toBe('View');
    expect(findNode(directTree, (n) => n.testID === 'direct-text')?.text).toBe('Direct Text');
    expect(findNode(directTree, (n) => n.testID === 'direct-img')?.contentMode).toBe('contain');
    expect(findNode(directTree, (n) => n.testID === 'direct-input')?.text).toBe('0');
    expect(findNode(directTree, (n) => n.testID === 'direct-press')?.style.opacity).toBe(0.5);
    expect(findNode(directTree, (n) => n.testID === 'direct-flat')?.children.length).toBe(2);

    // 2. React Fiber mode via renderRoot
    const h = React.createElement;
    function FiberShowcase() {
      return h(
        SafeAreaView as any,
        { testID: 'fiber-safe' },
        h(StatusBar as any, { barStyle: 'light-content' }),
        h(
          View as any,
          { testID: 'fiber-view' },
          h(Text as any, { testID: 'fiber-text' }, 'Fiber Text'),
          h(Image as any, {
            testID: 'fiber-img',
            source: { uri: '/tmp/b.png' },
            contentFit: 'contain',
          }),
          h(TextInput as any, { testID: 'fiber-input', value: 0, placeholder: 'Amount' }),
          h(
            TouchableOpacity as any,
            { testID: 'fiber-touch', activeOpacity: 0.3, pressed: true },
            h(Text as any, null, 'Tap')
          ),
          h(
            Pressable as any,
            {
              testID: 'fiber-press',
              pressed: true,
              style: ({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.4 : 1 }),
              children: ({ pressed }: { pressed: boolean }) =>
                h(Text as any, { testID: 'fiber-press-label' }, pressed ? 'Pressed' : 'Idle'),
            }
          ),
          h(
            ScrollView as any,
            { testID: 'fiber-scroll', horizontal: true, backgroundColor: '#1b262c' },
            h(Text as any, null, 'Row')
          ),
          h(FlatList as any, {
            testID: 'fiber-flat',
            data: [
              { id: '1', name: 'Alpha' },
              { id: '2', name: 'Beta' },
            ],
            keyExtractor: (item: { id: string }) => item.id,
            ListHeaderComponent: () => h(Text as any, { testID: 'fiber-flat-hdr' }, 'Header'),
            renderItem: ({ item }: { item: { id: string; name: string } }) =>
              h(Text as any, { testID: `item-${item.id}` }, item.name),
          })
        )
      );
    }

    const root = renderRoot(h(FiberShowcase));
    try {
      const tree = root.getSceneTree();
      expect(tree).not.toBeNull();
      expect(tree!.type).toBe('View');
      expect(tree!.testID).toBe('fiber-safe');
      // RCTSafeAreaView has no default style (Libraries/Components/SafeAreaView/SafeAreaView.js); its
      // padding is the window insets (a root view starts with all of them).
      expect(tree!.style.flex).toBeUndefined();
      expect(tree!.style.paddingTop).toBe(DEFAULT_SAFE_AREA_INSETS.top);
      expect(tree!.style.paddingBottom).toBe(DEFAULT_SAFE_AREA_INSETS.bottom);
      expect(findNode(tree, (n) => n.testID === 'fiber-text')?.text).toBe('Fiber Text');
      expect(findNode(tree, (n) => n.testID === 'fiber-img')?.imagePath).toBe('/tmp/b.png');
      expect(findNode(tree, (n) => n.testID === 'fiber-img')?.contentMode).toBe('contain');
      // Numeric 0 must render as '0', not ''
      expect(findNode(tree, (n) => n.testID === 'fiber-input')?.text).toBe('0');
      expect(findNode(tree, (n) => n.testID === 'fiber-touch')?.style.opacity).toBe(0.3);
      expect(findNode(tree, (n) => n.testID === 'fiber-press')?.style.opacity).toBe(0.4);
      expect(findNode(tree, (n) => n.testID === 'fiber-press-label')?.text).toBe('Pressed');
      const scroll = findNode(tree, (n) => n.testID === 'fiber-scroll');
      expect(scroll?.style.flexDirection).toBe('row');
      expect(scroll?.style.backgroundColor).toBe('#1b262c');
      const flat = findNode(tree, (n) => n.testID === 'fiber-flat');
      expect(flat?.accessibilityRole).toBe('list');
      expect(flat?.children.length).toBe(3); // Header + Alpha + Beta
      expect(findNode(tree, (n) => n.testID === 'item-2')?.text).toBe('Beta');
    } finally {
      root.unmount();
    }
  });

  test('mounts functional and class App exports via renderRoot and runReactNativeApp', async () => {
    const h = React.createElement;

    function FunctionalApp() {
      const [count, setCount] = useState(1);
      return h(
        View as any,
        { testID: 'fn-app' },
        h(Text as any, { testID: 'fn-count' }, `Count:${count}`),
        h(
          TouchableOpacity as any,
          { testID: 'fn-inc', onPress: () => setCount((c) => c + 1) },
          h(Text as any, null, '+1')
        )
      );
    }

    class ClassApp extends Component<Record<string, never>, { label: string }> {
      override state = { label: 'InitialClass' };
      override componentDidMount() {
        this.setState({ label: 'MountedClass' });
      }
      override render() {
        return h(
          View as any,
          { testID: 'cls-app' },
          h(Text as any, { testID: 'cls-label' }, this.state.label)
        );
      }
    }

    const fnRoot = renderRoot(h(FunctionalApp));
    try {
      expect(findNode(fnRoot.getSceneTree(), (n) => n.testID === 'fn-count')?.text).toBe('Count:1');
      const incBtn = findNode(fnRoot.getSceneTree(), (n) => n.testID === 'fn-inc');
      expect(incBtn?.onPress).toBeDefined();
      flushSync(() => {
        incBtn!.onPress!();
      });
      expect(findNode(fnRoot.getSceneTree(), (n) => n.testID === 'fn-count')?.text).toBe('Count:2');
    } finally {
      fnRoot.unmount();
    }

    const clsRoot = renderRoot(h(ClassApp));
    try {
      expect(findNode(clsRoot.getSceneTree(), (n) => n.testID === 'cls-label')?.text).toBe(
        'MountedClass'
      );
    } finally {
      clsRoot.unmount();
    }

    // Verify runReactNativeApp mounts both unmodified functional (blank) and class (expo-ts) apps
    const blankRes = await runReactNativeApp({ entryPath: BLANK_APP_ENTRY });
    try {
      expect(blankRes.root).toBeDefined();
      expect(
        findNode(blankRes.sceneTree, (n) => n.type === 'Text')?.text
      ).toBe('Universal React with Expo');
    } finally {
      blankRes.root.unmount();
      blankRes.nativeModule.close();
    }

    const classRes = await runReactNativeApp({ entryPath: EXPO_TS_ENTRY });
    try {
      expect(classRes.root).toBeDefined();
      expect(
        findNode(classRes.sceneTree, (n) => n.type === 'Text')?.text
      ).toBe('Open up App.js to start working on your app!');
    } finally {
      classRes.root.unmount();
      classRes.nativeModule.close();
    }
  }, 15_000);

  test('Zustand-like external store subscription via React.useSyncExternalStore + useEffect flush + interactive re-render', () => {
    // Minimal Zustand-like store
    let state = { items: ['Peach'], theme: 'light' as 'light' | 'dark' };
    const listeners = new Set<() => void>();
    const store = {
      getState: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      setState: (updater: (prev: typeof state) => typeof state) => {
        state = updater(state);
        for (const l of listeners) l();
      },
    };

    const effectLog: string[] = [];
    const h = React.createElement;

    function StoreConnectedApp() {
      const snap = useSyncExternalStore(store.subscribe, store.getState, store.getState);
      useEffect(() => {
        effectLog.push(`sync:${snap.theme}:${snap.items.length}`);
        return () => {
          effectLog.push(`cleanup:${snap.theme}:${snap.items.length}`);
        };
      }, [snap.theme, snap.items.length]);

      return h(
        View as any,
        { testID: 'store-root' },
        h(Text as any, { testID: 'store-summary' }, `${snap.theme}:${snap.items.join(',')}`),
        h(
          Pressable as any,
          {
            testID: 'toggle-theme',
            onPress: () =>
              store.setState((prev) => ({
                ...prev,
                theme: prev.theme === 'light' ? 'dark' : 'light',
                items: [...prev.items, 'Plum'],
              })),
          },
          h(Text as any, null, 'Toggle')
        )
      );
    }

    const root = renderRoot(h(StoreConnectedApp));
    expect(listeners.size).toBe(1);
    expect(findNode(root.getSceneTree(), (n) => n.testID === 'store-summary')?.text).toBe(
      'light:Peach'
    );
    expect(effectLog).toEqual(['sync:light:1']);

    // Interactive press mutates external store -> useSyncExternalStore re-renders + flushes useEffect
    const toggleBtn = findNode(root.getSceneTree(), (n) => n.testID === 'toggle-theme');
    flushSync(() => {
      toggleBtn!.onPress!();
    });
    expect(findNode(root.getSceneTree(), (n) => n.testID === 'store-summary')?.text).toBe(
      'dark:Peach,Plum'
    );
    expect(effectLog).toEqual(['sync:light:1', 'cleanup:light:1', 'sync:dark:2']);

    // External store mutation outside button also updates SceneTree cleanly
    flushSync(() => {
      store.setState((prev) => ({ ...prev, items: [...prev.items, 'Apricot'] }));
    });
    expect(findNode(root.getSceneTree(), (n) => n.testID === 'store-summary')?.text).toBe(
      'dark:Peach,Plum,Apricot'
    );

    // Unmount cleans up subscription and useEffect (stale_state check)
    root.unmount();
    expect(listeners.size).toBe(0);
    expect(effectLog[effectLog.length - 1]).toBe('cleanup:dark:3');
    flushSync(() => {
      store.setState((prev) => ({ ...prev, theme: 'light' }));
    });
    expect(root.getSceneTree()).toBeNull();
  });

  test('mounts unmodified external-apps/react-native-calculator via real react + react-reconciler, types "1000" -> clicks DOLLAR -> asserts "14.00"', async () => {
    expect(fs.existsSync(RN_CALC_ENTRY)).toBe(true);
    const bundle = await bundleReactNativeApp({ entryPath: RN_CALC_ENTRY });
    const mod = await bundle.loadModule<{ default: React.ComponentType }>();
    expect(typeof mod.default).toBe('function');

    const root = renderRoot(React.createElement(mod.default));
    try {
      const initialTree = root.getSceneTree();
      expect(initialTree).not.toBeNull();

      // Initial value of inputValue in App.js is numeric 0 -> renders "0"
      const inputNode = findNode(initialTree, (n) => n.type === 'TextInput');
      expect(inputNode).not.toBeNull();
      expect(inputNode!.text).toBe('0');
      expect(typeof inputNode!.onChangeText).toBe('function');

      // Type "1000" into TextInput via real React state update
      flushSync(() => {
        inputNode!.onChangeText!('1000');
      });
      const afterInput = root.getSceneTree();
      expect(findNode(afterInput, (n) => n.type === 'TextInput')?.text).toBe('1000');

      // Click DOLLAR button via real React state update
      const dollarBtn = findNode(
        afterInput,
        (n) => n.type === 'Button' && n.children?.[0]?.text === 'DOLLAR'
      );
      expect(dollarBtn).not.toBeNull();
      flushSync(() => {
        dollarBtn!.onPress!();
      });

      const afterPress = root.getSceneTree();
      const resultNode = findNode(afterPress, (n) => n.type === 'Text' && n.text === '14.00');
      expect(resultNode).not.toBeNull();
      expect(resultNode!.text).toBe('14.00');
    } finally {
      root.unmount();
    }
  });

  test('bundled app using real React useEffect & useSyncExternalStore runs end-to-end via bundler.ts + renderRoot', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-t2-real-react-'));
    const entry = path.join(tmpDir, 'App.jsx');
    fs.writeFileSync(
      entry,
      `
      import React, { useEffect, useState } from 'react';
      import { View, Text, TouchableOpacity } from 'react-native';

      export default function App() {
        const [status, setStatus] = useState('booting');
        useEffect(() => {
          setStatus('ready');
        }, []);
        return (
          <View testID="bundled-root">
            <Text testID="bundled-status">{status}</Text>
            <TouchableOpacity testID="bundled-btn" onPress={() => setStatus('clicked')}>
              <Text>Go</Text>
            </TouchableOpacity>
          </View>
        );
      }
      `,
      'utf8'
    );

    try {
      const bundle = await bundleReactNativeApp({ entryPath: entry });
      const mod = await bundle.loadModule<{ default: React.ComponentType }>();
      const root = renderRoot(React.createElement(mod.default));
      try {
        // useEffect ran synchronously on mount and transitioned booting -> ready
        expect(findNode(root.getSceneTree(), (n) => n.testID === 'bundled-status')?.text).toBe(
          'ready'
        );
        const btn = findNode(root.getSceneTree(), (n) => n.testID === 'bundled-btn');
        flushSync(() => {
          btn!.onPress!();
        });
        expect(findNode(root.getSceneTree(), (n) => n.testID === 'bundled-status')?.text).toBe(
          'clicked'
        );
      } finally {
        root.unmount();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('adversarial: malformed_input — invalid root element throws descriptive error without hanging flushSync', () => {
    const invalidPlainObject = { notAReactElement: true } as unknown as React.ReactNode;
    const invalidFunction = (() => null) as unknown as React.ReactNode;
    const invalidSymbol = Symbol('invalid-root') as unknown as React.ReactNode;

    const start = performance.now();
    expect(() => renderRoot(invalidPlainObject)).toThrow(/invalid root element/i);
    expect(() => renderRoot(invalidFunction)).toThrow(/invalid root element/i);
    expect(() => renderRoot(invalidSymbol)).toThrow(/invalid root element/i);
    const elapsed = performance.now() - start;

    // Must fail synchronously and immediately without hanging flushSync
    expect(elapsed).toBeLessThan(1000);

    // Subsequent valid renderRoot still works cleanly (no corrupted global reconciler state)
    const okRoot = renderRoot(React.createElement(Text as any, { testID: 'ok' }, 'Recovered'));
    expect(okRoot.getSceneTree()?.text).toBe('Recovered');
    okRoot.unmount();
  });
});
