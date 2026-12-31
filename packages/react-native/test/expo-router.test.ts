import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { useCallback } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { computeLayout } from '../../core/src/scene.ts';
import { renderSceneWithSkia } from '../../core/src/skia-renderer.ts';
import {
  Linking,
  bundleResolvedReactNativeProject,
  createExpoRouterStore,
  createFabricRoot as createOpenPeachRoot,
  matchExpoRoute,
  mockBridgeBus,
  parseDeepLinkToHref,
  resetExpoRouterStore,
  resetMockBridgeBus,
  resolveReactNativeProject,
  scanExpoRouterAppDir,
  triggerMockDeepLink,
  type SceneNode,
} from '../src/index.ts';
import {
  hasTurboExpoModuleBinding,
  resolveTurboExpoModuleBinding,
} from '../src/turbomodule-resolver.ts';
import {
  ExpoRouterProvider,
  Link,
  NativeTabs,
  Redirect,
  Slot,
  Stack,
  Tabs,
  Unmatched,
  parseHref,
  useFocusEffect,
  useGlobalSearchParams,
  useLocalSearchParams,
  usePathname,
  useRouter,
  useSegments,
  type ExpoRouterComponentMap,
  type ExpoRouterHref,
  type ExpoRouterManifest,
  type ExpoRouterMatchResult,
  type ExpoRouterParams,
  type ExpoRouterRouteEntry,
  type ExpoRouterSegment,
  type StackProps,
} from '../src/runtime/expo-router.ts';

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function findByTestID(root: SceneNode | null, testID: string): SceneNode | null {
  if (!root) return null;
  if (root.testID === testID) return root;
  for (const child of root.children ?? []) {
    const found = findByTestID(child, testID);
    if (found) return found;
  }
  return null;
}

function collectAllText(root: SceneNode | null, acc: string[] = []): string[] {
  if (!root) return acc;
  if (typeof root.text === 'string' && root.text.length > 0) {
    acc.push(root.text);
  }
  for (const child of root.children ?? []) {
    collectAllText(child, acc);
  }
  return acc;
}

function createMultiScreenExpoFixture(useSrcApp = false): string {
  const projectDir = makeTempDir('openpeach-t7-expo-router-');
  const appBase = useSrcApp ? path.join(projectDir, 'src/app') : path.join(projectDir, 'app');

  fs.mkdirSync(path.join(appBase, '(tabs)'), { recursive: true });
  fs.mkdirSync(path.join(appBase, 'item'), { recursive: true });
  fs.mkdirSync(path.join(appBase, 'docs'), { recursive: true });

  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify(
      {
        name: 't7-expo-router-fixture',
        main: 'expo-router/entry',
        dependencies: {
          react: '19.0.0',
          'react-native': '0.76.0',
          expo: '~52.0.0',
          'expo-router': '~4.0.0',
        },
      },
      null,
      2
    )
  );

  fs.writeFileSync(
    path.join(appBase, '_layout.tsx'),
    `
import React from 'react';
import { Stack } from 'expo-router';

export default function RootLayout() {
  return (
    <Stack screenOptions={{ headerShown: true }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="item/[id]" options={{ title: 'Item Detail' }} />
      <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'Quick Modal' }} />
    </Stack>
  );
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(appBase, '(tabs)/_layout.tsx'),
    `
import React from 'react';
import { Tabs } from 'expo-router';

export default function TabsLayout() {
  return (
    <Tabs>
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(appBase, '(tabs)/index.tsx'),
    `
import React from 'react';
import { View, Text } from 'react-native';
import { Link } from 'expo-router';
export default function HomeScreen() {
  return React.createElement(View, { testID: 'screen-home' }, React.createElement(Text, null, 'Home'), React.createElement(Link, { href: '/item/99?ref=home' }, 'Open Item 99'));
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(appBase, '(tabs)/settings.tsx'),
    `
import React from 'react';
import { View, Text } from 'react-native';
export default function SettingsScreen() {
  return React.createElement(View, { testID: 'screen-settings' }, React.createElement(Text, null, 'Settings'));
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(appBase, 'item/[id].tsx'),
    `
import React from 'react';
import { View, Text } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
export default function ItemScreen() {
  const { id } = useLocalSearchParams();
  return React.createElement(View, { testID: 'screen-item' }, React.createElement(Text, null, String(id)));
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(appBase, 'docs/[...slug].tsx'),
    `
import React from 'react';
import { View, Text } from 'react-native';
export default function DocsCatchAllScreen() {
  return React.createElement(View, { testID: 'screen-docs' }, React.createElement(Text, null, 'Docs'));
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(appBase, 'modal.tsx'),
    `
import React from 'react';
import { View, Text } from 'react-native';
export default function ModalScreen() {
  return React.createElement(View, { testID: 'screen-modal' }, React.createElement(Text, null, 'Modal Content'));
}
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(appBase, '+not-found.tsx'),
    `
import React from 'react';
import { View, Text } from 'react-native';
export default function NotFoundScreen() {
  return React.createElement(View, { testID: 'custom-not-found' }, React.createElement(Text, null, 'Custom 404'));
}
`,
    'utf8'
  );

  // Private helper file starting with `_` should be ignored by route scanner
  fs.writeFileSync(path.join(appBase, '_helpers.ts'), `export const noop = () => {};\n`, 'utf8');

  return projectDir;
}

describe('Todo 7: expo-router File-Based Route Manifest, Runtime & Linking Sync', () => {
  beforeEach(() => {
    resetMockBridgeBus();
    resetExpoRouterStore();
  });

  afterEach(() => {
    resetMockBridgeBus();
    resetExpoRouterStore();
  });

  test('build-time route scanner discovers nested _layout, (tabs), [id], [...slug], modal presentation, and +not-found', () => {
    const projectDir = createMultiScreenExpoFixture(false);
    const resolved = resolveReactNativeProject(projectDir);

    expect(resolved.projectKind).toBe('expo-router');
    expect(resolved.routerManifest).toBeDefined();

    const manifest = resolved.routerManifest!;
    expect(manifest.appDirRelative).toBe('app');
    expect(manifest.initialRoute).toBe('/');

    // Layouts ordered root-first
    expect(manifest.layouts.map((l) => l.id)).toEqual(['_layout', '(tabs)/_layout']);
    const rootLayout = manifest.layouts.find((l) => l.id === '_layout')!;
    expect(rootLayout.screenOptions['modal']?.presentation).toBe('modal');
    expect(rootLayout.screenOptions['modal']?.title).toBe('Quick Modal');

    // Routes exclude `_helpers.ts` and `_layout.tsx`
    const keys = manifest.routes.map((r) => r.routeKey);
    expect(keys).toContain('(tabs)/index');
    expect(keys).toContain('(tabs)/settings');
    expect(keys).toContain('item/[id]');
    expect(keys).toContain('docs/[...slug]');
    expect(keys).toContain('modal');
    expect(keys).not.toContain('_helpers');
    expect(keys).not.toContain('_layout');

    const tabsIndex = manifest.routes.find((r) => r.routeKey === '(tabs)/index')!;
    expect(tabsIndex.pathnamePattern).toBe('/');
    expect(tabsIndex.groups).toEqual(['tabs']);
    expect(tabsIndex.layoutChain).toEqual(['_layout', '(tabs)/_layout']);
    expect(tabsIndex.isIndex).toBe(true);

    const itemRoute = manifest.routes.find((r) => r.routeKey === 'item/[id]')!;
    expect(itemRoute.pattern).toBe('/item/:id');
    expect(itemRoute.paramNames).toEqual(['id']);
    expect(itemRoute.isDynamic).toBe(true);
    expect(itemRoute.layoutChain).toEqual(['_layout']);

    const docsRoute = manifest.routes.find((r) => r.routeKey === 'docs/[...slug]')!;
    expect(docsRoute.pattern).toBe('/docs/*slug');
    expect(docsRoute.paramNames).toEqual(['slug']);
    expect(itemRoute.specificity).toBeGreaterThan(docsRoute.specificity);

    const modalRoute = manifest.routes.find((r) => r.routeKey === 'modal')!;
    expect(modalRoute.presentation).toBe('modal');

    expect(manifest.notFoundRoute?.routeKey).toBe('+not-found');

    // Also verify `src/app/` convention works identically
    const srcProjectDir = createMultiScreenExpoFixture(true);
    const srcResolved = resolveReactNativeProject(srcProjectDir);
    expect(srcResolved.routerManifest?.appDirRelative).toBe('src/app');
    expect(srcResolved.routerManifest?.routes.length).toBe(manifest.routes.length);
  });

  test('happy path: nested (tabs) switching, <Link> tap, router.push("/item/99?ref=home"), modal overlay, router.back(), and CanvasKit render', async () => {
    const projectDir = createMultiScreenExpoFixture(false);
    const manifest = scanExpoRouterAppDir(projectDir, path.join(projectDir, 'app'));
    const store = createExpoRouterStore({ manifest, initialUrl: '/', syncLinking: false });

    const focusEvents: string[] = [];
    let latestParams: Record<string, string | string[]> = {};
    let latestGlobalParams: Record<string, string | string[]> = {};
    let latestPathname = '';
    let latestSegments: string[] = [];

    function RootLayout() {
      return React.createElement(
        'View',
        { testID: 'root-layout-wrapper', style: { flex: 1 } },
        React.createElement<StackProps>(
          Stack,
          { screenOptions: { headerShown: true } },
          React.createElement(Stack.Screen, { name: '(tabs)', options: { headerShown: false } }),
          React.createElement(Stack.Screen, { name: 'item/[id]', options: { title: 'Item Detail' } }),
          React.createElement(Stack.Screen, {
            name: 'modal',
            options: { presentation: 'modal', title: 'Quick Modal' },
          })
        )
      );
    }

    function TabsLayout() {
      return React.createElement(
        'View',
        { testID: 'tabs-layout-wrapper', style: { flex: 1 } },
        React.createElement(
          Tabs,
          null,
          React.createElement(Tabs.Screen, { name: 'index', options: { title: 'Home' } }),
          React.createElement(Tabs.Screen, { name: 'settings', options: { title: 'Settings' } })
        )
      );
    }

    function HomeScreen() {
      const pathname = usePathname();
      const segments = useSegments();
      latestPathname = pathname;
      latestSegments = segments;

      useFocusEffect(
        useCallback(() => {
          focusEvents.push('home:focus');
          return () => {
            focusEvents.push('home:blur');
          };
        }, [])
      );

      return React.createElement(
        'View',
        { testID: 'screen-home', style: { flex: 1, padding: 16, gap: 12, backgroundColor: '#FFFFFF' } },
        React.createElement('Text', { style: { fontSize: 20, fontWeight: '700', color: '#1C1C1E' } }, 'Home Tab'),
        React.createElement(
          Link,
          { href: '/item/99?ref=home', testID: 'link-item-99' },
          'Go to Item 99'
        ),
        React.createElement(
          Link,
          { href: '/modal', testID: 'link-open-modal' },
          'Open Modal'
        )
      );
    }

    function SettingsScreen() {
      latestPathname = usePathname();
      latestSegments = useSegments();
      useFocusEffect(
        useCallback(() => {
          focusEvents.push('settings:focus');
          return () => {
            focusEvents.push('settings:blur');
          };
        }, [])
      );
      return React.createElement(
        'View',
        { testID: 'screen-settings', style: { flex: 1, padding: 16, backgroundColor: '#FFFFFF' } },
        React.createElement('Text', { style: { fontSize: 20, color: '#1C1C1E' } }, 'Settings Tab')
      );
    }

    function ItemScreen() {
      const r = useRouter();
      latestParams = useLocalSearchParams();
      latestGlobalParams = useGlobalSearchParams();
      latestPathname = usePathname();
      latestSegments = useSegments();

      return React.createElement(
        'View',
        { testID: 'screen-item', style: { flex: 1, padding: 16, gap: 8, backgroundColor: '#FFFFFF' } },
        React.createElement(
          'Text',
          { testID: 'item-summary', style: { fontSize: 18, color: '#1C1C1E' } },
          `Item #${String(latestParams.id)} (ref=${String(latestParams.ref ?? '')})`
        ),
        React.createElement(
          'Pressable',
          {
            testID: 'btn-set-tab-param',
            onPress: () => r.setParams({ tab: 'specs' }),
          },
          React.createElement('Text', null, 'Set Tab Param')
        )
      );
    }

    function ModalScreen() {
      latestPathname = usePathname();
      return React.createElement(
        'View',
        { testID: 'screen-modal', style: { padding: 16 } },
        React.createElement('Text', { style: { fontSize: 16, color: '#1C1C1E' } }, 'Modal Body')
      );
    }

    const components: ExpoRouterComponentMap = {
      _layout: RootLayout,
      '(tabs)/_layout': TabsLayout,
      '(tabs)/index': HomeScreen,
      '(tabs)/settings': SettingsScreen,
      'item/[id]': ItemScreen,
      modal: ModalScreen,
    };

    const root = createOpenPeachRoot();
    root.render(React.createElement(ExpoRouterProvider, { manifest, components, store }));

    // 1. Initial render composes `_layout` -> `(tabs)/_layout` -> `(tabs)/index`
    let tree = root.getSceneTree();
    expect(findByTestID(tree, 'root-layout-wrapper')).not.toBeNull();
    expect(findByTestID(tree, 'tabs-layout-wrapper')).not.toBeNull();
    expect(findByTestID(tree, 'screen-home')).not.toBeNull();
    expect(findByTestID(tree, 'expo-router-tab-bar')).not.toBeNull();
    expect(latestPathname).toBe('/');
    expect(latestSegments).toEqual(['(tabs)']);
    expect(focusEvents).toContain('home:focus');

    // 2. Tap Settings tab in bottom tab bar
    const settingsTab = findByTestID(tree, 'expo-router-tab-settings');
    expect(settingsTab?.onPress).toBeDefined();
    root.flushSync(() => {
      settingsTab!.onPress!();
    });
    tree = root.getSceneTree();
    expect(findByTestID(tree, 'screen-settings')).not.toBeNull();
    expect(latestPathname).toBe('/settings');
    expect(latestSegments).toEqual(['(tabs)', 'settings']);
    expect(focusEvents).toContain('settings:focus');

    // 3. Switch back to Home tab, then tap <Link href="/item/99?ref=home">
    const homeTab = findByTestID(tree, 'expo-router-tab-index');
    root.flushSync(() => {
      homeTab!.onPress!();
    });
    tree = root.getSceneTree();
    const itemLink = findByTestID(tree, 'link-item-99');
    expect(itemLink?.onPress).toBeDefined();
    root.flushSync(() => {
      itemLink!.onPress!();
    });

    tree = root.getSceneTree();
    expect(findByTestID(tree, 'screen-item')).not.toBeNull();
    expect(findByTestID(tree, 'expo-router-stack-header')).not.toBeNull();
    expect(latestPathname).toBe('/item/99');
    expect(latestParams).toEqual({ id: '99', ref: 'home' });
    expect(latestGlobalParams).toEqual({ id: '99', ref: 'home' });
    expect(store.canGoBack()).toBe(true);
    expect(collectAllText(tree)).toContain('Item #99 (ref=home)');

    // 4. Test router.setParams()
    const setParamBtn = findByTestID(tree, 'btn-set-tab-param');
    root.flushSync(() => {
      setParamBtn!.onPress!();
    });
    expect(latestParams).toEqual({ id: '99', ref: 'home', tab: 'specs' });

    // 5. Push modal route and verify modal overlay renders over underlying screen
    root.flushSync(() => {
      store.push('/modal');
    });
    tree = root.getSceneTree();
    expect(findByTestID(tree, 'expo-router-modal')).not.toBeNull();
    expect(findByTestID(tree, 'expo-router-modal-sheet')).not.toBeNull();
    expect(findByTestID(tree, 'screen-modal')).not.toBeNull();
    expect(findByTestID(tree, 'screen-item')).not.toBeNull();

    // Render modal SceneTree with CanvasKit/Skia to confirm crisp non-empty PNG output
    const layout = computeLayout(tree!, { x: 0, y: 0, width: 390, height: 844 });
    const rendered = await renderSceneWithSkia(layout, { width: 390, height: 844, scale: 1 });
    expect(rendered.png.byteLength).toBeGreaterThan(500);

    // 6. Dismiss modal via dismiss button -> returns to /item/99, then router.back() -> /
    const dismissBtn = findByTestID(tree, 'expo-router-modal-dismiss');
    root.flushSync(() => {
      dismissBtn!.onPress!();
    });
    tree = root.getSceneTree();
    expect(findByTestID(tree, 'expo-router-modal')).toBeNull();
    expect(findByTestID(tree, 'screen-item')).not.toBeNull();

    root.flushSync(() => {
      store.back();
    });
    tree = root.getSceneTree();
    expect(findByTestID(tree, 'screen-home')).not.toBeNull();
    expect(latestPathname).toBe('/');

    root.unmount();
    store.detachLinkingSync();
  });

  test('happy path: bidirectional Linking & MockBridgeBus deep-link sync (myapp://item/42?tab=info)', async () => {
    const projectDir = createMultiScreenExpoFixture(false);
    const manifest = scanExpoRouterAppDir(projectDir, path.join(projectDir, 'app'));
    const store = createExpoRouterStore({ manifest, initialUrl: '/', scheme: 'myapp' });

    let observedParams: Record<string, string | string[]> = {};
    let observedPath = '';

    function RootLayout() {
      return React.createElement(Slot);
    }
    function HomeScreen() {
      observedPath = usePathname();
      observedParams = useLocalSearchParams();
      return React.createElement('View', { testID: 'dl-home' }, React.createElement('Text', null, 'Home'));
    }
    function ItemScreen() {
      observedPath = usePathname();
      observedParams = useLocalSearchParams();
      return React.createElement(
        'View',
        { testID: 'dl-item' },
        React.createElement('Text', null, `${String(observedParams.id)}:${String(observedParams.tab)}`)
      );
    }
    function DocsScreen() {
      observedPath = usePathname();
      observedParams = useLocalSearchParams();
      return React.createElement('View', { testID: 'dl-docs' }, React.createElement('Text', null, 'Docs'));
    }
    function SettingsScreen() {
      observedPath = usePathname();
      observedParams = useLocalSearchParams();
      return React.createElement('View', { testID: 'dl-settings' }, React.createElement('Text', null, 'Settings'));
    }

    const root = createOpenPeachRoot();
    root.render(
      React.createElement(ExpoRouterProvider, {
        manifest,
        store,
        components: {
          _layout: RootLayout,
          '(tabs)/index': HomeScreen,
          '(tabs)/settings': SettingsScreen,
          'item/[id]': ItemScreen,
          'docs/[...slug]': DocsScreen,
        },
      })
    );

    // 1. Trigger deep link from MockBridgeBus (Mock Control Panel path)
    root.flushSync(() => {
      triggerMockDeepLink('myapp://item/42?tab=info');
    });
    expect(observedPath).toBe('/item/42');
    expect(observedParams).toEqual({ id: '42', tab: 'info' });
    expect(findByTestID(root.getSceneTree(), 'dl-item')).not.toBeNull();

    // 2. Trigger deep link via Linking.openURL() with catch-all route
    let openUrlPromise: Promise<boolean> | null = null;
    root.flushSync(() => {
      openUrlPromise = Linking.openURL('myapp://docs/guides/routing?v=2');
    });
    await openUrlPromise;
    expect(observedPath).toBe('/docs/guides/routing');
    expect(observedParams).toEqual({ slug: ['guides', 'routing'], v: '2' });
    expect(findByTestID(root.getSceneTree(), 'dl-docs')).not.toBeNull();

    // 3. Bidirectional sync: router.push() updates MockBridgeBus initialURL
    root.flushSync(() => {
      store.push('/settings');
    });
    expect(mockBridgeBus.getInitialURL()).toBe('myapp://settings');
    expect(observedPath).toBe('/settings');

    root.unmount();
    store.detachLinkingSync();
  });

  test('happy path: <Redirect> replaces route and bundler resolves expo-router to authoritative bridge', async () => {
    const projectDir = createMultiScreenExpoFixture(false);
    const manifest = scanExpoRouterAppDir(projectDir, path.join(projectDir, 'app'));
    const store = createExpoRouterStore({ manifest, initialUrl: '/', syncLinking: false });

    function RedirectingHome() {
      return React.createElement(Redirect, { href: '/settings' });
    }
    function SettingsScreen() {
      return React.createElement('View', { testID: 'redirected-settings' }, React.createElement('Text', null, 'Arrived'));
    }

    const root = createOpenPeachRoot();
    root.render(
      React.createElement(ExpoRouterProvider, {
        manifest,
        store,
        components: {
          '(tabs)/index': RedirectingHome,
          '(tabs)/settings': SettingsScreen,
        },
      })
    );
    expect(store.getCurrentEntry().pathname).toBe('/settings');
    expect(findByTestID(root.getSceneTree(), 'redirected-settings')).not.toBeNull();
    root.unmount();

    // Verify TurboModule/ExpoModulesCore resolver & bundler integration
    expect(hasTurboExpoModuleBinding('expo-router')).toBe(true);
    expect(resolveTurboExpoModuleBinding('expo-router')?.hostModulePath.replace(/\\/g, '/')).toEndWith('runtime/expo-router.ts');

    const outDir = makeTempDir('openpeach-t7-bundle-out-');
    const bundled = await bundleResolvedReactNativeProject(projectDir, { outDir });
    expect(bundled.project.routerManifest?.routes.length).toBeGreaterThanOrEqual(5);
    expect(fs.existsSync(bundled.bundlePath)).toBe(true);
  });

  test('failure path: navigating to "/does/not/exist" renders +not-found or fallback <Unmatched /> without throwing or blanking SceneTree', () => {
    const projectDir = createMultiScreenExpoFixture(false);
    const manifest = scanExpoRouterAppDir(projectDir, path.join(projectDir, 'app'));

    // Case A: Custom `+not-found.tsx` registered
    const storeWithCustom = createExpoRouterStore({ manifest, initialUrl: '/', syncLinking: false });
    const rootA = createOpenPeachRoot();
    rootA.render(
      React.createElement(ExpoRouterProvider, {
        manifest,
        store: storeWithCustom,
        components: {
          _layout: () => React.createElement(Slot),
          '(tabs)/index': () => React.createElement('View', { testID: 'home-ok' }),
          '+not-found': () =>
            React.createElement(
              'View',
              { testID: 'custom-not-found-screen' },
              React.createElement('Text', null, 'Custom 404 Page')
            ),
        },
      })
    );

    expect(() => {
      rootA.flushSync(() => {
        storeWithCustom.push('/does/not/exist');
      });
    }).not.toThrow();

    const treeA = rootA.getSceneTree();
    expect(treeA).not.toBeNull();
    expect(findByTestID(treeA, 'custom-not-found-screen')).not.toBeNull();
    expect(storeWithCustom.getCurrentEntry().matched).toBe(false);
    rootA.unmount();

    // Case B: No `+not-found.tsx` component -> built-in structured `<Unmatched />` screen + recovery button
    const manifestNo404 = { ...manifest, notFoundRoute: undefined };
    const storeFallback = createExpoRouterStore({ manifest: manifestNo404, initialUrl: '/', syncLinking: false });
    const rootB = createOpenPeachRoot();
    rootB.render(
      React.createElement(ExpoRouterProvider, {
        manifest: manifestNo404,
        store: storeFallback,
        components: {
          '(tabs)/index': () => React.createElement('View', { testID: 'home-recovered' }),
        },
      })
    );

    rootB.flushSync(() => {
      storeFallback.push('/does/not/exist');
    });

    let treeB = rootB.getSceneTree();
    expect(findByTestID(treeB, 'expo-router-not-found')).not.toBeNull();
    expect(collectAllText(treeB).join(' ')).toContain('/does/not/exist');

    // Tap "Go Home" button on Unmatched screen to recover cleanly
    const goHomeBtn = findByTestID(treeB, 'expo-router-not-found-home');
    expect(goHomeBtn?.onPress).toBeDefined();
    rootB.flushSync(() => {
      goHomeBtn!.onPress!();
    });
    treeB = rootB.getSceneTree();
    expect(findByTestID(treeB, 'home-recovered')).not.toBeNull();
    expect(storeFallback.getCurrentEntry().pathname).toBe('/');
    rootB.unmount();

    // Safe no-op on back() at root + malformed deep link + zero window.history usage
    expect(storeFallback.canGoBack()).toBe(false);
    expect(() => storeFallback.back()).not.toThrow();
    expect(parseDeepLinkToHref('')).toBeNull();
    expect(parseDeepLinkToHref('not a valid url')).toBeNull();
    expect(matchExpoRoute(manifest, '/does/not/exist').matched).toBe(false);

    const routerHostPath = resolveTurboExpoModuleBinding('expo-router')!.hostModulePath;
    const bridgeSource = fs.readFileSync(routerHostPath, 'utf8');
    expect(bridgeSource).not.toMatch(/window\.history/);
    expect(Unmatched).toBeDefined();
  });

  test('NativeTabs resolves arbitrary SF Symbols from the generated tab-bar glyph set', () => {
    const projectDir = createMultiScreenExpoFixture();
    const manifest = scanExpoRouterAppDir(projectDir, path.join(projectDir, 'app'));
    const store = createExpoRouterStore({ manifest, initialUrl: '/', syncLinking: false });
    const root = createOpenPeachRoot();

    root.render(
      React.createElement(ExpoRouterProvider, {
        manifest,
        store,
        components: {
          _layout: () => React.createElement(Slot),
          '(tabs)/_layout': () => {
            const TabsComp = NativeTabs as React.ComponentType<{ tintColor?: string; children?: React.ReactNode }>;
            const TriggerComp = NativeTabs.Trigger as React.ComponentType<{ name?: string; children?: React.ReactNode }>;
            const IconComp = NativeTabs.Trigger.Icon as React.ComponentType<{ sf?: { default?: string; selected?: string } }>;
            const LabelComp = NativeTabs.Trigger.Label as React.ComponentType<{ children?: React.ReactNode }>;
            return React.createElement(
              TabsComp,
              { tintColor: '#ffd33d' },
              React.createElement(
                TriggerComp,
                { name: 'index' },
                React.createElement(IconComp, { sf: { default: 'star', selected: 'star.fill' } }),
                React.createElement(LabelComp, null, 'Favorites')
              ),
              React.createElement(
                TriggerComp,
                { name: 'settings' },
                React.createElement(IconComp, { sf: { default: 'gearshape', selected: 'gearshape.fill' } }),
                React.createElement(LabelComp, null, 'Settings')
              )
            );
          },
          '(tabs)/index': () => React.createElement('View', { testID: 'favorites-screen' }),
          '(tabs)/settings': () => React.createElement('View', { testID: 'settings-screen' }),
        },
      })
    );

    const tree = root.getSceneTree();
    const starIcon = findByTestID(tree, 'native-tab-icon-star.fill');
    const gearIcon = findByTestID(tree, 'native-tab-icon-gearshape');
    expect(starIcon).not.toBeNull();
    expect(gearIcon).not.toBeNull();
    expect(starIcon?.vectorDrawList?.ops.length).toBeGreaterThan(0);
    expect(gearIcon?.vectorDrawList?.ops.length).toBeGreaterThan(0);
    root.unmount();
  });

  test('default Tabs renders ElementsHeader, tabBarIcon, respects tabBarShowLabel=false, and uses UIKit tab bar height', () => {
    const projectDir = createMultiScreenExpoFixture();
    const manifest = scanExpoRouterAppDir(projectDir, path.join(projectDir, 'app'));
    const store = createExpoRouterStore({ manifest, initialUrl: '/', syncLinking: false });
    const root = createOpenPeachRoot();

    root.render(
      React.createElement(ExpoRouterProvider, {
        manifest,
        store,
        components: {
          _layout: () => React.createElement(Slot),
          '(tabs)/_layout': () =>
            React.createElement(
              Tabs,
              null,
              React.createElement(Tabs.Screen, {
                name: 'index',
                options: {
                  title: 'Products',
                  tabBarShowLabel: false,
                  tabBarIcon: ({ color, focused }: { color: string; focused: boolean }) =>
                    React.createElement('Text', { testID: 'icon-products', style: { color } }, focused ? 'F' : 'U'),
                },
              }),
              React.createElement(Tabs.Screen, {
                name: 'settings',
                options: {
                  title: 'Settings',
                  tabBarShowLabel: false,
                  tabBarIcon: ({ color, focused }: { color: string; focused: boolean }) =>
                    React.createElement('Text', { testID: 'icon-settings', style: { color } }, focused ? 'F' : 'U'),
                },
              })
            ),
          '(tabs)/index': () => React.createElement('View', { testID: 'products-screen' }),
          '(tabs)/settings': () => React.createElement('View', { testID: 'settings-screen' }),
        },
      })
    );

    const tree = root.getSceneTree();
    const header = findByTestID(tree, 'navigation-header');
    expect(header).not.toBeNull();
    expect(collectAllText(header)).toContain('Products');

    const tabBar = findByTestID(tree, 'expo-router-tab-bar');
    expect(tabBar).not.toBeNull();
    // 49pt UIKit bar + 34pt iPhone 17 Pro bottom safe area = 83pt
    expect(tabBar?.style.height).toBe(83);
    expect(['rgb(255, 255, 255)', 'rgba(255, 255, 255, 1)']).toContain(tabBar?.style.backgroundColor ?? '');

    // Labels hidden when tabBarShowLabel=false, icons rendered with active/inactive tints
    expect(findByTestID(tree, 'expo-router-tab-label-index')).toBeNull();
    expect(findByTestID(tree, 'expo-router-tab-label-settings')).toBeNull();
    const activeIcon = findByTestID(tree, 'icon-products');
    const inactiveIcon = findByTestID(tree, 'icon-settings');
    expect(activeIcon?.text).toBe('F');
    expect(['rgb(0, 122, 255)', 'rgba(0, 122, 255, 1)']).toContain(activeIcon?.style.color ?? '');
    expect(inactiveIcon?.text).toBe('U');
    expect(['#8E8E8F', 'rgba(142, 142, 143, 1)']).toContain(inactiveIcon?.style.color ?? '');
    root.unmount();
  });

  describe('Protected', () => {
    const screen = (testID: string) => () => React.createElement('View', { testID });

    function renderGuarded(files: string[], layout: (signedIn: boolean) => React.ReactElement, initialUrl = '/') {
      const projectDir = makeTempDir('openpeach-protected-');
      for (const file of ['_layout', ...files]) {
        const abs = path.join(projectDir, 'app', `${file}.tsx`);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, 'export default () => null;');
      }
      const manifest = scanExpoRouterAppDir(projectDir, path.join(projectDir, 'app'));
      const store = createExpoRouterStore({ manifest, initialUrl, syncLinking: false });
      const root = createOpenPeachRoot();
      let setSignedIn: (value: boolean) => void = () => {};
      function Layout() {
        const [signedIn, set] = React.useState(false);
        setSignedIn = set;
        return layout(signedIn);
      }
      const components: ExpoRouterComponentMap = { _layout: Layout };
      for (const file of files) components[file] = screen(file);
      root.flushSync(() => {
        root.render(React.createElement(ExpoRouterProvider, { manifest, store, components, initialUrl }));
      });
      const settle = async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      };
      return {
        root,
        store,
        shows: (file: string) => findByTestID(root.getSceneTree(), file) !== null,
        push: async (href: string) => {
          root.flushSync(() => store.push(href));
          await settle();
        },
        signIn: async (value: boolean) => {
          root.flushSync(() => setSignedIn(value));
          await settle();
        },
        settle,
      };
    }

    const signInStack = (signedIn: boolean) =>
      React.createElement(
        Stack,
        null,
        React.createElement(
          Stack.Protected,
          { guard: signedIn },
          React.createElement(Stack.Screen, { name: 'index' }),
          React.createElement(Stack.Screen, { name: 'account' })
        ),
        React.createElement(
          Stack.Protected,
          { guard: !signedIn },
          React.createElement(Stack.Screen, { name: 'sign-in' }),
          React.createElement(Stack.Screen, { name: 'help' })
        )
      );

    test('opens the first allowed screen and follows the guard when it changes', async () => {
      const app = renderGuarded(['index', 'account', 'sign-in', 'help'], signInStack);
      await app.settle();
      expect(app.shows('sign-in')).toBe(true);
      expect(app.shows('index')).toBe(false);

      await app.signIn(true);
      expect(app.shows('index')).toBe(true);
      expect(app.shows('sign-in')).toBe(false);

      await app.push('/account');
      expect(app.shows('account')).toBe(true);
      await app.signIn(false);
      expect(app.shows('sign-in')).toBe(true);
      expect(app.store.canGoBack()).toBe(false);
      app.root.unmount();
    });

    test('a push to a blocked screen stays on the current screen', async () => {
      const app = renderGuarded(['index', 'account', 'sign-in', 'help'], signInStack, '/help');
      await app.settle();
      await app.push('/account');
      expect(app.shows('help')).toBe(true);
      expect(app.shows('account')).toBe(false);
      app.root.unmount();
    });

    test('switches between two groups that share the URL "/"', async () => {
      const app = renderGuarded(['(app)/index', '(auth)/index'], (signedIn) =>
        React.createElement(
          Stack,
          null,
          React.createElement(
            Stack.Protected,
            { guard: signedIn },
            React.createElement(Stack.Screen, { name: '(app)' })
          ),
          React.createElement(
            Stack.Protected,
            { guard: !signedIn },
            React.createElement(Stack.Screen, { name: '(auth)' })
          )
        )
      );
      await app.settle();
      expect(app.shows('(auth)/index')).toBe(true);
      await app.signIn(true);
      expect(app.shows('(app)/index')).toBe(true);
      expect(app.shows('(auth)/index')).toBe(false);
      app.root.unmount();
    });

    test('uses redirectTo of the outermost failing guard', async () => {
      const app = renderGuarded(['index', 'account', 'sign-in'], (signedIn) =>
        React.createElement(
          Stack,
          null,
          React.createElement(Stack.Screen, { name: 'index' }),
          React.createElement(Stack.Screen, { name: 'sign-in' }),
          React.createElement(
            Stack.Protected,
            { guard: signedIn, redirectTo: '/sign-in' },
            React.createElement(
              Stack.Protected,
              { guard: false, redirectTo: '/' },
              React.createElement(Stack.Screen, { name: 'account' })
            )
          )
        )
      );
      await app.push('/account');
      expect(app.shows('sign-in')).toBe(true);
      app.root.unmount();
    });

    test('hides the tab of a blocked screen', async () => {
      const app = renderGuarded(['index', 'admin'], (signedIn) =>
        React.createElement(
          Tabs,
          null,
          React.createElement(Tabs.Screen, { name: 'index', options: { title: 'Home' } }),
          React.createElement(
            Tabs.Protected,
            { guard: signedIn },
            React.createElement(Tabs.Screen, { name: 'admin', options: { title: 'Admin' } })
          )
        )
      );
      await app.settle();
      expect(collectAllText(app.root.getSceneTree())).not.toContain('Admin');
      await app.signIn(true);
      expect(collectAllText(app.root.getSceneTree())).toContain('Admin');
      app.root.unmount();
    });
  });
});

function makeSyntheticSegment(raw: string): ExpoRouterSegment {
  if (raw.startsWith('(') && raw.endsWith(')')) {
    return { raw, kind: 'group', groupName: raw.slice(1, -1) };
  }
  if (raw === 'index') {
    return { raw, kind: 'index' };
  }
  if (raw === '+not-found') {
    return { raw, kind: 'not-found' };
  }
  if (raw.startsWith('[[...') && raw.endsWith(']]')) {
    return { raw, kind: 'optional-catch-all', paramName: raw.slice(5, -2) };
  }
  if (raw.startsWith('[...') && raw.endsWith(']')) {
    return { raw, kind: 'catch-all', paramName: raw.slice(4, -1) };
  }
  if (raw.startsWith('[') && raw.endsWith(']')) {
    return { raw, kind: 'dynamic', paramName: raw.slice(1, -1) };
  }
  return { raw, kind: 'static' };
}

function makeSyntheticRoute(
  routeKey: string,
  specificityOverride?: number
): ExpoRouterRouteEntry {
  const parts = routeKey.split('/').filter(Boolean);
  const segments = parts.map(makeSyntheticSegment);
  const urlSegments = segments.filter((s, idx) => {
    if (s.kind === 'group') return false;
    if (s.kind === 'index' && idx === segments.length - 1) return false;
    return true;
  });
  const paramNames = urlSegments
    .filter((s) => s.paramName)
    .map((s) => s.paramName!);
  const isDynamic = urlSegments.some(
    (s) => s.kind === 'dynamic' || s.kind === 'catch-all' || s.kind === 'optional-catch-all'
  );
  const isIndex = segments[segments.length - 1]?.kind === 'index';
  const isNotFound = segments.some((s) => s.kind === 'not-found');
  let specificity = 0;
  for (const s of urlSegments) {
    if (s.kind === 'static') specificity += 100;
    else if (s.kind === 'dynamic') specificity += 10;
    else if (s.kind === 'catch-all') specificity += 2;
    else if (s.kind === 'optional-catch-all') specificity += 1;
  }
  return {
    routeKey,
    pattern: `/${urlSegments.map((s) => (s.paramName ? `:${s.paramName}` : s.raw)).join('/')}`,
    pathnamePattern: `/${urlSegments.map((s) => s.raw).join('/')}`,
    filePath: `/app/${routeKey}.tsx`,
    relativePath: `app/${routeKey}.tsx`,
    segments,
    urlSegments,
    groups: segments.filter((s) => s.kind === 'group').map((s) => s.groupName!),
    layoutChain: ['_layout'],
    isIndex,
    isNotFound,
    isDynamic,
    paramNames,
    presentation: 'card',
    specificity: specificityOverride ?? specificity,
  };
}

function naiveMatchExpoRoute(
  manifest: ExpoRouterManifest | null,
  href: ExpoRouterHref
): ExpoRouterMatchResult {
  const { pathname, search, queryParams } = parseHref(href);
  const pathParts = pathname === '/' ? [] : pathname.slice(1).split('/').filter(Boolean);

  if (manifest && Array.isArray(manifest.routes)) {
    const sorted = [...manifest.routes].sort((a, b) => b.specificity - a.specificity);
    for (const route of sorted) {
      if (route.isNotFound) continue;
      const urlSegs = route.urlSegments;
      const params: ExpoRouterParams = {};
      let pIdx = 0;
      let matched = true;
      let terminated = false;
      for (let sIdx = 0; sIdx < urlSegs.length; sIdx++) {
        const seg = urlSegs[sIdx]!;
        if (seg.kind === 'catch-all') {
          if (pIdx >= pathParts.length) {
            matched = false;
          } else {
            const rest = pathParts.slice(pIdx).map((part) => {
              try {
                return decodeURIComponent(part);
              } catch {
                return part;
              }
            });
            if (seg.paramName) params[seg.paramName] = rest;
            terminated = true;
          }
          break;
        }
        if (seg.kind === 'optional-catch-all') {
          const rest = pathParts.slice(pIdx).map((part) => {
            try {
              return decodeURIComponent(part);
            } catch {
              return part;
            }
          });
          if (seg.paramName && rest.length > 0) params[seg.paramName] = rest;
          terminated = true;
          break;
        }
        if (pIdx >= pathParts.length) {
          matched = false;
          break;
        }
        const part = pathParts[pIdx]!;
        if (seg.kind === 'dynamic') {
          if (seg.paramName) {
            try {
              params[seg.paramName] = decodeURIComponent(part);
            } catch {
              params[seg.paramName] = part;
            }
          }
          pIdx++;
        } else if (seg.kind === 'static') {
          if (part !== seg.raw) {
            matched = false;
            break;
          }
          pIdx++;
        }
      }
      if (matched && (terminated || pIdx === pathParts.length)) {
        return {
          matched: true,
          pathname,
          search,
          route,
          routeKey: route.routeKey,
          segments: route.segments.filter((s) => s.kind !== 'index').map((s) => s.raw),
          params: { ...queryParams, ...params },
          presentation: route.presentation,
        };
      }
    }
  }

  const notFound = manifest?.notFoundRoute ?? null;
  return {
    matched: false,
    pathname,
    search,
    route: notFound,
    routeKey: notFound ? notFound.routeKey : '+not-found',
    segments: ['+not-found'],
    params: { ...queryParams },
    presentation: 'card',
  };
}

function buildSyntheticManifest(routeCount: number): ExpoRouterManifest {
  const routes: ExpoRouterRouteEntry[] = [
    makeSyntheticRoute('(tabs)/index'),
    makeSyntheticRoute('(tabs)/settings'),
    makeSyntheticRoute('(auth)/login'),
    makeSyntheticRoute('item/[id]'),
    makeSyntheticRoute('item/[id]/reviews/[reviewId]'),
    makeSyntheticRoute('[org]/settings'),
    makeSyntheticRoute('docs/[...slug]'),
    makeSyntheticRoute('files/[[...path]]'),
  ];
  for (let i = 0; routes.length < routeCount; i++) {
    const mod = i % 5;
    if (mod === 0) {
      routes.push(makeSyntheticRoute(`(tabs)/section-${i}/page-${i}`));
    } else if (mod === 1) {
      routes.push(makeSyntheticRoute(`catalog-${i}/[itemId]`));
    } else if (mod === 2) {
      routes.push(makeSyntheticRoute(`workspace-${i}/[teamId]/members/[memberId]`));
    } else if (mod === 3) {
      routes.push(makeSyntheticRoute(`static-${i}`));
    } else {
      routes.push(makeSyntheticRoute(`archive-${i}/[...rest]`));
    }
  }
  const notFoundRoute = makeSyntheticRoute('+not-found');
  return {
    appDir: '/app',
    appDirRelative: 'app',
    layouts: [],
    routes,
    notFoundRoute,
    initialRoute: '/',
  };
}

describe('Memoized WeakMap Route Index parity, tie-breaking, invalidation & scale', () => {
  test('exact deepEqual parity vs naive scan across static, dynamic, optional/catch-all, groups, ties, queries, slashes, and misses', () => {
    const notFoundRoute = makeSyntheticRoute('+not-found');
    const manifest: ExpoRouterManifest = {
      appDir: '/app',
      appDirRelative: 'app',
      layouts: [],
      notFoundRoute,
      initialRoute: '/',
      routes: [
        makeSyntheticRoute('(tabs)/index'),
        makeSyntheticRoute('(marketing)/index', 0), // tied specificity with (tabs)/index
        makeSyntheticRoute('(tabs)/settings'),
        makeSyntheticRoute('(alt)/settings', 100), // tied static specificity -> earlier wins
        makeSyntheticRoute('item/[id]', 110),
        makeSyntheticRoute('item/special', 110), // tied static vs dynamic -> earlier dynamic wins
        makeSyntheticRoute('tie-static/special', 110),
        makeSyntheticRoute('tie-static/[id]', 110), // tied static vs dynamic -> earlier static wins
        makeSyntheticRoute('[org]/profile', 110),
        makeSyntheticRoute('acme/[section]', 110), // tied wildcard-first vs static-first -> earlier wins
        makeSyntheticRoute('docs/[...slug]', 102),
        makeSyntheticRoute('docs/intro', 102), // tied catch-all vs static -> earlier catch-all wins
        makeSyntheticRoute('files/[[...path]]', 101),
        makeSyntheticRoute('boosted/[...any]', 999), // catch-all with higher specificity than static
        makeSyntheticRoute('boosted/exact', 200),
        makeSyntheticRoute('users/[id]/posts/[postId]'),
        notFoundRoute,
      ],
    };

    const probes: ExpoRouterHref[] = [
      '/',
      '///',
      '/?tab=home',
      '/settings/',
      '/settings?theme=dark&lang=en',
      '/item/42?ref=feed',
      '/item/special',
      '/item/hello%20world/',
      '/tie-static/special',
      '/tie-static/99',
      '/acme/profile',
      '/acme/billing',
      '/other/profile',
      '/docs/intro',
      '/docs/guides/getting-started/install/',
      '/docs',
      '/files',
      '/files/',
      '/files/a/b/c.txt?dl=1',
      '/boosted/exact',
      '/users/u-1/posts/p-2?sort=asc',
      '/does/not/exist?from=404',
      { pathname: '/users/[id]/posts/[postId]', params: { id: 'u7', postId: 'p9', extra: '1' } },
      { pathname: '/files/[[...path]]', params: { path: ['dir', 'file.md'] } },
      { pathname: '/files/[[...path]]', params: {} },
    ];

    // Run twice to exercise both cold index build and warm WeakMap hit
    for (let pass = 0; pass < 2; pass++) {
      for (const href of probes) {
        const expected = naiveMatchExpoRoute(manifest, href);
        const actual = matchExpoRoute(manifest, href);
        expect(actual).toEqual(expected);
      }
    }

    // Mutating returned segments must not corrupt cached displaySegments
    const first = matchExpoRoute(manifest, '/settings');
    first.segments.push('MUTATED');
    const second = matchExpoRoute(manifest, '/settings');
    expect(second.segments).toEqual(['(tabs)', 'settings']);
  });

  test('automatically invalidates WeakMap cache on manifest.routes push, pop, and array replacement', () => {
    const manifest: ExpoRouterManifest = {
      appDir: '/app',
      appDirRelative: 'app',
      layouts: [],
      routes: [makeSyntheticRoute('(tabs)/index')],
      initialRoute: '/',
    };

    expect(matchExpoRoute(manifest, '/fresh').matched).toBe(false);

    // Push a new route -> routesLen changes -> cache invalidates
    manifest.routes.push(makeSyntheticRoute('fresh'));
    const afterPush = matchExpoRoute(manifest, '/fresh');
    expect(afterPush.matched).toBe(true);
    expect(afterPush.routeKey).toBe('fresh');

    // Pop the route -> routesLen changes -> cache invalidates
    manifest.routes.pop();
    expect(matchExpoRoute(manifest, '/fresh').matched).toBe(false);

    // Replace manifest.routes with same-length array -> routesRef changes -> cache invalidates
    manifest.routes = [makeSyntheticRoute('replaced')];
    const afterReplace = matchExpoRoute(manifest, '/replaced');
    expect(afterReplace.matched).toBe(true);
    expect(afterReplace.routeKey).toBe('replaced');
    expect(matchExpoRoute(manifest, '/').matched).toBe(false);
  });

  test('bad condition: 500-route and 2,000-route manifests x 500 matches preserve exact deepEqual parity', () => {
    for (const routeCount of [500, 2000]) {
      const manifest = buildSyntheticManifest(routeCount);
      const queries: string[] = [];
      for (let i = 0; i < 500; i++) {
        const kind = i % 6;
        if (kind === 0) {
          queries.push(`/section-${(i * 5) % routeCount}/page-${(i * 5) % routeCount}`);
        } else if (kind === 1) {
          queries.push(`/catalog-${((i * 5) % (routeCount - 10)) + 1}/item-${i}?v=${i}`);
        } else if (kind === 2) {
          queries.push(`/workspace-${((i * 5) % (routeCount - 10)) + 2}/t${i}/members/m${i}`);
        } else if (kind === 3) {
          queries.push(`/static-${((i * 5) % (routeCount - 10)) + 3}`);
        } else if (kind === 4) {
          queries.push(`/archive-${((i * 5) % (routeCount - 10)) + 4}/2026/12/doc-${i}`);
        } else {
          queries.push(`/missing/path/${i}`);
        }
      }

      for (const href of queries) {
        expect(matchExpoRoute(manifest, href)).toEqual(naiveMatchExpoRoute(manifest, href));
      }
    }
  });
});

