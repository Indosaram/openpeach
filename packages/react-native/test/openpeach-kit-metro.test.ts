import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { DeviceSettingsStore } from '../../core/src/device-settings.ts';
import {
  Alert,
  flushFabricSync,
  mockBridgeBus,
  renderFabricRoot,
  resetMockBridgeBus,
  type SceneNode,
} from '../src/index.ts';
import {
  NumericText,
  ProgressiveBlurView,
  animation,
  haptics,
  materials,
  runtime,
  setOpenPeachKitRuntimeContext,
  text,
  ui,
} from '../src/openpeach-kit.ts';
import {
  HERMES_BYTECODE_MAGIC,
  MetroConnectorError,
  buildOpenPeachConfigPrelude,
  connectMetroHmr,
  discoverRunningDevServers,
  fetchMetroBundle,
  isHermesBytecode,
  parseMetroTarget,
  resolveMetroBundleAssets,
  type MetroHmrReloadEvent,
  type MetroHmrUpdateEvent,
} from '../src/metro-connector.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function collectText(node: SceneNode | null): string[] {
  if (!node) return [];
  const out: string[] = [];
  if (node.type === 'Text' && typeof node.text === 'string') {
    out.push(node.text);
  }
  for (const child of node.children ?? []) {
    out.push(...collectText(child));
  }
  return out;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('openpeach-kit (Clean-room stub primitives)', () => {
  beforeEach(() => {
    resetMockBridgeBus();
    Alert.dismiss();
    setOpenPeachKitRuntimeContext(null);
  });

  afterEach(() => {
    resetMockBridgeBus();
    Alert.dismiss();
    setOpenPeachKitRuntimeContext(null);
  });

  test('haptics wires impact, notification, selection, and patterns to mockBridgeBus with accurate strength', () => {
    expect(haptics.isImpactStyle('heavy')).toBe(true);
    expect(haptics.isImpactStyle('invalid')).toBe(false);
    expect(haptics.isNotificationType('warning')).toBe(true);
    expect(haptics.isNotificationType('light')).toBe(false);

    haptics.impact('light');
    haptics.notification('success');
    haptics.selection();
    const seq = haptics.playHapticPattern([
      'soft',
      { kind: 'impact', style: 'rigid' },
      { kind: 'notification', type: 'error' },
      { intensity: 0.95 },
    ]);
    expect(seq.length).toBe(4);

    const log = mockBridgeBus.getHapticLog();
    expect(log.map((e) => `${e.kind}:${e.style}`)).toEqual([
      'impact:light',
      'notification:success',
      'selection:selection',
      'impact:soft',
      'impact:rigid',
      'notification:error',
      'impact:heavy',
    ]);

    expect(haptics.hapticStrength('selection')).toBe(0.25);
    expect(haptics.hapticStrength('heavy')).toBe(1.0);
    expect(haptics.hapticStrength(['light', 'error'])).toBe(0.95);
    expect(() => haptics.impact('mega' as never)).toThrow(RangeError);
    expect(() => haptics.notification('boom' as never)).toThrow(RangeError);
  });

  test('animation.spring and animation.springResponse convert response/dampingFraction, duration/bounce, and direct physics', () => {
    const resp = animation.springResponse({ duration: 0.5, bounce: 0 });
    expect(resp).toEqual({ response: 0.5, dampingFraction: 1 });

    const bouncy = animation.springResponse({ duration: 0.4, bounce: 0.3 });
    expect(bouncy.response).toBe(0.4);
    expect(bouncy.dampingFraction).toBeCloseTo(0.7, 5);

    const overdamped = animation.springResponse({ duration: 0.5, bounce: -0.5 });
    expect(overdamped.dampingFraction).toBeCloseTo(2.0, 5);

    const fromDuration = animation.spring({ duration: 0.5, bounce: 0 });
    const fromResponse = animation.spring({ response: 0.5, dampingFraction: 1 });
    expect(fromDuration).toEqual(fromResponse);
    expect(fromDuration.mass).toBe(1);
    expect(fromDuration.stiffness).toBeCloseTo((2 * Math.PI / 0.5) ** 2, 2);
    expect(fromDuration.damping).toBeCloseTo(2 * Math.sqrt(fromDuration.stiffness), 2);

    const direct = animation.spring({ mass: 2, stiffness: 300, damping: 24 });
    expect(direct).toEqual({ mass: 2, stiffness: 300, damping: 24 });

    expect(() => animation.spring({ duration: 0 })).toThrow(RangeError);
    expect(() => animation.spring({ response: -1, dampingFraction: 0.5 })).toThrow(RangeError);
  });

  test('materials.ProgressiveBlurView validates props and emits BlurView with progressiveMask metadata', () => {
    const el = ProgressiveBlurView({
      maxRadius: 24,
      direction: 'bottom',
      startOffset: 0.25,
      blurStyle: 'systemThinMaterial',
      testID: 'header-blur',
    });
    expect(el.type).toBe('BlurView');
    const props = el.props as Record<string, unknown>;
    expect(props.testID).toBe('header-blur');
    expect(props.maxRadius).toBe(24);
    expect(props.direction).toBe('bottom');
    expect(props.startOffset).toBe(0.25);
    expect(props.blurStyle).toBe('systemThinMaterial');
    expect(props.progressiveMask).toEqual({
      direction: 'bottom',
      startOffset: 0.25,
      maxRadius: 24,
      stops: [
        { location: 0, blurFactor: 0 },
        { location: 0.25, blurFactor: 0 },
        { location: 1, blurFactor: 1 },
      ],
    });
    expect(materials.ProgressiveBlurView).toBe(ProgressiveBlurView);

    // Renders cleanly through Fabric reconciler
    const root = renderFabricRoot(
      React.createElement(ProgressiveBlurView, { direction: 'center', maxRadius: 16, startOffset: 0.4 })
    );
    try {
      expect(root.getSceneTree()).not.toBeNull();
    } finally {
      root.unmount();
    }

    // Validation errors
    expect(() => ProgressiveBlurView({ maxRadius: -4 })).toThrow(RangeError);
    expect(() => ProgressiveBlurView({ direction: 'left' as never })).toThrow(RangeError);
    expect(() => ProgressiveBlurView({ startOffset: 1.5 })).toThrow(RangeError);
  });

  test('text.NumericText formats numbers via Intl.NumberFormat with numericText contentTransition and animation metadata', () => {
    const el = NumericText({
      value: 12345.67,
      locale: 'en-US',
      formatOptions: { style: 'currency', currency: 'USD' },
      animation: { duration: 0.4, bounce: 0.2 },
    });
    expect(el.type).toBe('Text');
    const props = el.props as Record<string, unknown>;
    expect(props.contentTransition).toBe('numericText');
    expect(props.children).toBe('$12,345.67');
    expect((props.animation as { enabled: boolean; mode: string }).enabled).toBe(true);
    expect((props.animation as { enabled: boolean; mode: string }).mode).toBe('spring');
    expect(text.NumericText).toBe(NumericText);

    const root = renderFabricRoot(
      React.createElement(NumericText, { value: 9876, locale: 'en-US', suffix: ' pts' })
    );
    try {
      expect(collectText(root.getSceneTree())).toContain('9,876 pts');
    } finally {
      root.unmount();
    }
  });

  test('ui exports full SwiftUI-aligned primitive catalog and renders interactive trees via Fabric', () => {
    const expectedUiKeys = [
      'Host',
      'HStack',
      'VStack',
      'ZStack',
      'Spacer',
      'Divider',
      'ScrollView',
      'List',
      'Section',
      'Text',
      'Button',
      'Toggle',
      'Switch',
      'Slider',
      'Stepper',
      'Picker',
      'ProgressView',
      'TextField',
      'SecureField',
      'Image',
      'Rectangle',
      'RoundedRectangle',
      'Capsule',
      'Circle',
      'LinearGradient',
      'GlassEffectContainer',
    ] as const;

    for (const key of expectedUiKeys) {
      expect(typeof ui[key]).toBe('function');
    }

    let pressedCount = 0;
    let stepperVal = 2;
    let picked = '';

    const tree = React.createElement(
      ui.Host,
      { testID: 'demo-host' },
      React.createElement(
        ui.VStack,
        { spacing: 12 },
        React.createElement(
          ui.HStack,
          { spacing: 8 },
          React.createElement(ui.Text, null, 'Hello SwiftUI'),
          React.createElement(ui.Spacer, null),
          React.createElement(ui.Image, { systemName: 'star.fill', size: 18 })
        ),
        React.createElement(ui.Divider, null),
        React.createElement(
          ui.ZStack,
          null,
          React.createElement(ui.RoundedRectangle, { fill: '#1C1C1E', cornerRadius: 16 }),
          React.createElement(ui.Capsule, { fill: '#007AFF' }),
          React.createElement(ui.Circle, { fill: '#34C759' }),
          React.createElement(ui.Rectangle, { fill: '#FF9500' })
        ),
        React.createElement(ui.LinearGradient, { colors: ['#FF6B6B', '#FFD93D'] }),
        React.createElement(
          ui.GlassEffectContainer,
          { spacing: 8, interactive: true },
          React.createElement(ui.Button, {
            label: 'Tap Me',
            variant: 'borderedProminent',
            onPress: () => {
              pressedCount += 1;
            },
          })
        ),
        React.createElement(
          ui.List,
          null,
          React.createElement(
            ui.Section,
            { title: 'Controls' },
            React.createElement(ui.Toggle, { label: 'Dark Mode', isOn: true }),
            React.createElement(ui.Switch, { value: false }),
            React.createElement(ui.Slider, { value: 0.6, min: 0, max: 1 }),
            React.createElement(ui.Stepper, {
              label: 'Qty',
              value: stepperVal,
              min: 0,
              max: 10,
              onValueChange: (v) => {
                stepperVal = v;
              },
            }),
            React.createElement(ui.Picker, {
              options: ['Day', 'Week', 'Month'],
              selectedIndex: 1,
              onOptionSelected: ({ option }) => {
                picked = option;
              },
            }),
            React.createElement(ui.ProgressView, { progress: 0.75 }),
            React.createElement(ui.TextField, { placeholder: 'Name', value: 'Peach' }),
            React.createElement(ui.SecureField, { placeholder: 'PIN', value: '1234' })
          )
        ),
        React.createElement(ui.ScrollView, { axes: 'horizontal' })
      )
    );

    const root = renderFabricRoot(tree);
    try {
      const scene = root.getSceneTree();
      expect(scene).not.toBeNull();
      const texts = collectText(scene);
      expect(texts).toContain('Hello SwiftUI');
      expect(texts).toContain('Tap Me');
      expect(texts).toContain('Controls');
      expect(texts).toContain('Dark Mode');
      expect(texts).toContain('Week');

      // Exercise button, stepper, and picker interactions on the rendered tree
      const findById = (n: SceneNode | null, id: string): SceneNode | null => {
        if (!n) return null;
        if (n.testID === id) return n;
        for (const c of n.children ?? []) {
          const hit = findById(c, id);
          if (hit) return hit;
        }
        return null;
      };

      flushFabricSync(() => {
        findById(scene, 'swiftui-button')?.onPress?.();
        findById(scene, 'swiftui-stepper-increment')?.onPress?.();
        findById(scene, 'swiftui-picker-option-2')?.onPress?.();
      });
      expect(pressedCount).toBe(1);
      expect(stepperVal).toBe(3);
      expect(picked).toBe('Month');
    } finally {
      root.unmount();
    }
  });

  test('runtime exposes platform, permissions, notifications, alerts, and live DeviceSettingsStore', () => {
    const store = new DeviceSettingsStore({
      runtime: { deviceModel: 'iphone-duo', posture: 'open', colorScheme: 'dark', fontSize: 1.64 },
    });
    setOpenPeachKitRuntimeContext({
      devicePresetId: 'iphone-duo',
      settingsStore: store,
    });

    mockBridgeBus.setPermission('camera', 'granted');
    mockBridgeBus.triggerMockNotification({ title: 'Build Ready', body: 'OpenPeach bundle live' });
    Alert.alert('Confirm', 'Proceed with update?', [{ text: 'OK' }]);

    expect(runtime.getPlatform()).toEqual({
      os: 'ios',
      version: '27.1',
      devicePresetId: 'iphone-duo',
      isSimulator: true,
    });
    expect(runtime.getSystemPermissions().camera).toBe('granted');
    expect(runtime.getNativeNotifications().map((n) => n.title)).toEqual(['Build Ready']);
    expect(runtime.getNativeAlerts()[0]?.title).toBe('Confirm');
    expect(runtime.getDeviceSettings().colorScheme).toBe('dark');
    expect(runtime.getDeviceSettings().fontSize).toBe(1.64);
  });

  test('P1-14: custom settingsStore receives settings patch, nested style arrays flatten, and Toggle exposes a11y state on outer testID View', () => {
    // 1. Custom settingsStore receives `settings` patch via setOpenPeachKitRuntimeContext
    const customStore = new DeviceSettingsStore({
      runtime: { colorScheme: 'light', fontSize: 1.0 },
    });
    setOpenPeachKitRuntimeContext({
      settingsStore: customStore,
      settings: { colorScheme: 'dark', reduceMotion: true },
    });
    expect(customStore.get().colorScheme).toBe('dark');
    expect(customStore.get().reduceMotion).toBe(true);
    expect(runtime.getDeviceSettings().colorScheme).toBe('dark');
    expect(runtime.getDeviceSettings().reduceMotion).toBe(true);

    // Follow-up patch without re-passing settingsStore still updates active customStore
    setOpenPeachKitRuntimeContext({ settings: { boldText: true } });
    expect(customStore.get().boldText).toBe(true);
    expect(runtime.getDeviceSettings().boldText).toBe(true);

    // 2. Nested style arrays flatten recursively in SwiftUI primitives
    const styled = ui.VStack({
      style: [
        { padding: 6 },
        [{ margin: 10 }, [{ opacity: 0.75, backgroundColor: '#112233' }, false as never, null as never]],
      ] as never,
    });
    const mergedStyle = (styled.props as { style: Record<string, unknown> }).style;
    expect(mergedStyle.padding).toBe(6);
    expect(mergedStyle.margin).toBe(10);
    expect(mergedStyle.opacity).toBe(0.75);
    expect(mergedStyle.backgroundColor).toBe('#112233');
    expect('0' in mergedStyle).toBe(false);

    // 3. Toggle attaches isOn & accessibilityState.checked onto outer testID View
    const toggleOn = ui.Toggle({ testID: 'my-toggle', label: 'Wi-Fi', isOn: true });
    const toggleOnProps = toggleOn.props as Record<string, unknown>;
    expect(toggleOnProps.testID).toBe('my-toggle');
    expect(toggleOnProps.isOn).toBe(true);
    expect(toggleOnProps.accessibilityState).toEqual({ checked: true });

    const toggleOff = ui.Toggle({ testID: 'my-toggle-off', label: 'BT', value: false, disabled: true });
    const toggleOffProps = toggleOff.props as Record<string, unknown>;
    expect(toggleOffProps.isOn).toBe(false);
    expect(toggleOffProps.accessibilityState).toEqual({ checked: false, disabled: true });
  });
});

describe('metro-connector (Local Bun.serve Metro/Expo/One/HMR & Bundle Files)', () => {
  test('parseMetroTarget resolves ports, server URLs, bundle URLs, local .jsbundle + .map, and rejects Hermes bytecode', () => {
    expect(parseMetroTarget('8081')).toEqual({
      kind: 'server',
      input: '8081',
      serverUrl: 'http://127.0.0.1:8081',
      host: '127.0.0.1',
      port: 8081,
      protocol: 'http:',
    });

    expect(parseMetroTarget('http://localhost:8081')).toEqual({
      kind: 'server',
      input: 'http://localhost:8081',
      serverUrl: 'http://localhost:8081',
      host: 'localhost',
      port: 8081,
      protocol: 'http:',
    });

    const bundleTarget = parseMetroTarget(
      'https://dev.example.com/index.bundle?platform=android&dev=false'
    );
    expect(bundleTarget).toEqual({
      kind: 'bundle-url',
      input: 'https://dev.example.com/index.bundle?platform=android&dev=false',
      bundleUrl: 'https://dev.example.com/index.bundle?platform=android&dev=false',
      serverUrl: 'https://dev.example.com',
      sourcemapUrl: 'https://dev.example.com/index.map?platform=android&dev=false',
      platform: 'android',
      dev: false,
    });

    // Local JS bundle + sibling .map
    const dir = makeTempDir('op-metro-local-');
    const jsBundlePath = path.join(dir, 'main.jsbundle');
    const mapPath = path.join(dir, 'main.jsbundle.map');
    fs.writeFileSync(jsBundlePath, 'console.log("hello metro");\n', 'utf8');
    fs.writeFileSync(mapPath, JSON.stringify({ version: 3, sources: ['App.tsx'] }), 'utf8');

    const localTarget = parseMetroTarget(jsBundlePath);
    expect(localTarget).toEqual({
      kind: 'local-file',
      input: jsBundlePath,
      filePath: jsBundlePath,
      sourcemapPath: mapPath,
    });

    // Hermes binary bytecode rejection (c61fbc03c103191f)
    const hbcPath = path.join(dir, 'hermes.jsbundle');
    const hbcBytes = new Uint8Array(32);
    hbcBytes.set(HERMES_BYTECODE_MAGIC, 0);
    fs.writeFileSync(hbcPath, hbcBytes);

    expect(isHermesBytecode(hbcBytes)).toBe(true);
    expect(() => parseMetroTarget(hbcPath)).toThrow(MetroConnectorError);
    try {
      parseMetroTarget(hbcPath);
    } catch (err) {
      expect((err as MetroConnectorError).code).toBe('ERR_HERMES_BYTECODE');
      expect((err as Error).message).toContain('c61fbc03c103191f');
    }
  });

  test('discoverRunningDevServers detects local Metro, Expo, and One mock servers concurrently', async () => {
    const metroServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/status') {
          return new Response('packager-status:running');
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const expoServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/') {
          return new Response(
            JSON.stringify({
              runtimeVersion: '1.0.0',
              launchAsset: { url: `${url.origin}/index.bundle?platform=ios` },
            }),
            {
              headers: {
                'content-type': 'application/expo+json',
                'expo-protocol-version': '1',
              },
            }
          );
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const oneServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/__one/status') {
          return new Response('one:running', {
            headers: { 'x-one-dev-server': '1' },
          });
        }
        return new Response('Not found', { status: 404 });
      },
    });

    // Pick an unused ephemeral port to confirm bounded timeout / refused port handling
    const unusedServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response('bye'),
    });
    const deadPort = unusedServer.port!;
    unusedServer.stop(true);

    try {
      const found = await discoverRunningDevServers(
        [metroServer.port!, expoServer.port!, oneServer.port!, deadPort],
        { timeoutMs: 500 }
      );
      expect(found.map((s) => ({ port: s.port, kind: s.kind }))).toEqual([
        { port: metroServer.port!, kind: 'metro' },
        { port: expoServer.port!, kind: 'expo' },
        { port: oneServer.port!, kind: 'one' },
      ]);
    } finally {
      metroServer.stop(true);
      expoServer.stop(true);
      oneServer.stop(true);
    }
  });

  test('fetchMetroBundle fetches JS bundle + sourcemap, resolves assets, rejects remote Hermes bytecode, and executes config prelude', async () => {
    const mockBundleSource = `
var __asset = registerAsset({
  httpServerLocation: "/assets/images",
  name: "peach-logo",
  type: "png",
  scales: [1, 2, 3],
  hash: "abc123"
});
globalThis.__BUNDLE_RAN__ = {
  envFlag: process.env.OPENPEACH_DEMO_FLAG,
  remappedUrl: globalThis.__openpeachApplyNetworkRemap("https://api.prod.example/v1/items?ok=1"),
  modOverride: globalThis.__openpeachResolveModuleOverride("node_modules/analytics-sdk/index.js"),
  pkgStub: globalThis.__openpeachResolvePackageStub("react-native-maps", "view", "AIRMap"),
};
//# sourceMappingURL=/index.map?platform=ios&dev=true&minify=false
`;
    const mockMap = JSON.stringify({ version: 3, sources: ['index.js'], mappings: 'AAAA' });

    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/index.bundle') {
          return new Response(mockBundleSource, {
            headers: { 'content-type': 'application/javascript' },
          });
        }
        if (url.pathname === '/index.map') {
          return new Response(mockMap, {
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.pathname === '/hermes.bundle') {
          const hbc = new Uint8Array(24);
          hbc.set(HERMES_BYTECODE_MAGIC, 0);
          return new Response(hbc, {
            headers: { 'content-type': 'application/octet-stream' },
          });
        }
        return new Response('Not found', { status: 404 });
      },
    });

    try {
      const fetched = await fetchMetroBundle(String(server.port), {
        platform: 'ios',
        dev: true,
        config: {
          env: { OPENPEACH_DEMO_FLAG: 'enabled-from-config' },
          network: { remap: { 'api.prod.example': '127.0.0.1:9999' } },
          modules: { 'analytics-sdk': { inline: { mocked: true } } },
          packages: { 'react-native-maps': { views: { AIRMap: 'noop' } } },
        },
      });

      expect(fetched.platform).toBe('ios');
      expect(fetched.dev).toBe(true);
      expect(fetched.sourceMap).toBe(mockMap);
      expect(fetched.assets.length).toBe(1);
      expect(fetched.assets[0]).toMatchObject({
        name: 'peach-logo',
        type: 'png',
        scales: [1, 2, 3],
        hash: 'abc123',
        url: `http://127.0.0.1:${server.port}/assets/images/peach-logo.png?platform=ios&hash=abc123`,
      });
      expect(fetched.configApplied).toEqual({
        moduleOverrides: 1,
        packageStubs: 1,
        envKeys: 1,
        networkRemaps: 1,
      });

      // Execute wrappedCode in isolated mock global to prove prelude runtime behavior
      const sandboxGlobal: Record<string, unknown> = {
        registerAsset: (a: unknown) => a,
        process: { env: {} },
      };
      const execFn = new Function(
        'globalThis',
        'process',
        'registerAsset',
        fetched.wrappedCode
      );
      execFn(sandboxGlobal, sandboxGlobal.process, sandboxGlobal.registerAsset);

      const result = sandboxGlobal.__BUNDLE_RAN__ as {
        envFlag: string;
        remappedUrl: string;
        modOverride: { matched: boolean; exports: { mocked: boolean } };
        pkgStub: { stubKind: string };
      };
      expect(result.envFlag).toBe('enabled-from-config');
      expect(result.remappedUrl).toBe('https://127.0.0.1:9999/v1/items?ok=1');
      expect(result.modOverride.matched).toBe(true);
      expect(result.modOverride.exports).toEqual({ mocked: true });
      expect(result.pkgStub.stubKind).toBe('noop');

      // Remote Hermes bytecode bundle must also be rejected cleanly
      await expect(
        fetchMetroBundle(`http://127.0.0.1:${server.port}/hermes.bundle?platform=ios`)
      ).rejects.toMatchObject({ code: 'ERR_HERMES_BYTECODE' });
    } finally {
      server.stop(true);
    }
  });

  test('connectMetroHmr streams Fast Refresh updates, full reload events, errors, and cleans up on close', async () => {
    const receivedFromClient: Record<string, unknown>[] = [];
    const updates: MetroHmrUpdateEvent[] = [];
    const reloads: MetroHmrReloadEvent[] = [];
    const errors: Error[] = [];

    let openedResolve!: () => void;
    const opened = new Promise<void>((resolve) => {
      openedResolve = resolve;
    });

    let allEventsResolve!: () => void;
    const allEvents = new Promise<void>((resolve) => {
      allEventsResolve = resolve;
    });

    const checkDone = () => {
      if (updates.length >= 1 && reloads.length >= 1 && errors.length >= 1) {
        allEventsResolve();
      }
    };

    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/hot' && srv.upgrade(req)) {
          return undefined;
        }
        return new Response('Not found', { status: 404 });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: 'update-start', body: { isInitialUpdate: false } }));
          ws.send(
            JSON.stringify({
              type: 'update',
              body: {
                revisionId: 'rev-42',
                added: [],
                modified: [{ module: [7, '__d(function(){},7,[]);'], sourceURL: 'App.tsx' }],
                deleted: [],
              },
            })
          );
          ws.send(JSON.stringify({ type: 'update-done' }));
          ws.send(JSON.stringify({ type: 'reload', body: { reason: 'native-module-changed' } }));
          ws.send(JSON.stringify({ type: 'error', body: { message: 'SyntaxError in App.tsx' } }));
        },
        message(_ws, raw) {
          receivedFromClient.push(JSON.parse(String(raw)) as Record<string, unknown>);
        },
      },
    });

    const conn = connectMetroHmr(
      `http://127.0.0.1:${server.port}`,
      {
        onOpen: () => openedResolve(),
        onUpdate: (ev) => {
          updates.push(ev);
          checkDone();
        },
        onReload: (ev) => {
          reloads.push(ev);
          checkDone();
        },
        onError: (err) => {
          errors.push(err);
          checkDone();
        },
      },
      {
        entryPoints: [`http://127.0.0.1:${server.port}/index.bundle?platform=ios&dev=true`],
      }
    );

    try {
      expect(conn.wsUrl).toBe(`ws://127.0.0.1:${server.port}/hot`);
      await opened;
      await allEvents;

      expect(updates.length).toBe(1);
      expect(updates[0]?.revisionId).toBe('rev-42');
      expect(updates[0]?.isInitialUpdate).toBe(false);
      expect(updates[0]?.modified[0]?.module[0]).toBe(7);

      expect(reloads.length).toBe(1);
      expect(reloads[0]?.reason).toBe('native-module-changed');

      expect(errors.length).toBe(1);
      expect(errors[0]?.message).toContain('SyntaxError in App.tsx');

      // Give server a brief tick to record register-entrypoints message
      await new Promise((r) => setTimeout(r, 20));
      expect(receivedFromClient[0]).toEqual({
        type: 'register-entrypoints',
        entryPoints: [`http://127.0.0.1:${server.port}/index.bundle?platform=ios&dev=true`],
      });

      conn.close();
      await conn.closed;
    } finally {
      conn.close();
      server.stop(true);
    }
  });

  test('P0-4: blocks sourcemap SSRF, mid-bundle fake sourceMappingURL, local sourcemap traversal, and asset path traversal', async () => {
    let internalHitCount = 0;
    const internalServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        internalHitCount += 1;
        return new Response('{"secret":"metadata"}', { status: 200 });
      },
    });

    const metroServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/ssrf.bundle') {
          return new Response(
            `console.log("ok");\n//# sourceMappingURL=http://127.0.0.1:${internalServer.port}/secret.map\n`
          );
        }
        if (url.pathname === '/literal.bundle') {
          return new Response(
            `const s = "//# sourceMappingURL=http://127.0.0.1:${internalServer.port}/fake.map";\nconsole.log(s);\n`
          );
        }
        if (url.pathname === '/malformed.bundle') {
          return new Response(`console.log("ok");\n//# sourceMappingURL=http://[::1\n`);
        }
        return new Response('Not found', { status: 404 });
      },
    });

    try {
      // Cross-origin sourcemap must NOT be fetched (SSRF blocked)
      const ssrfRes = await fetchMetroBundle(
        `http://127.0.0.1:${metroServer.port}/ssrf.bundle?platform=ios`
      );
      expect(ssrfRes.sourceMap).toBeNull();
      expect(ssrfRes.sourceMapUrl).toBeNull();
      expect(internalHitCount).toBe(0);

      // String literal inside bundle must NOT trigger sourceMappingURL extraction
      const litRes = await fetchMetroBundle(
        `http://127.0.0.1:${metroServer.port}/literal.bundle?platform=ios`
      );
      expect(litRes.sourceMap).toBeNull();
      expect(internalHitCount).toBe(0);

      // Malformed sourceMappingURL must return null cleanly without throwing TypeError
      const badUrlRes = await fetchMetroBundle(
        `http://127.0.0.1:${metroServer.port}/malformed.bundle?platform=ios`
      );
      expect(badUrlRes.sourceMap).toBeNull();
      expect(badUrlRes.sourceMapUrl).toBeNull();

      // Local bundle rejects remote http:// sourcemap and ../ / symlink local sourcemap traversal
      const rootDir = makeTempDir('op-metro-local-sec-');
      const outsideDir = makeTempDir('op-metro-outside-sec-');
      const outsideMap = path.join(outsideDir, 'secret.map');
      fs.writeFileSync(outsideMap, '{"version":3,"sources":["secret.ts"]}');
      const symlinkMap = path.join(rootDir, 'linked.map');
      fs.symlinkSync(outsideMap, symlinkMap);

      const relToOutside = path.relative(rootDir, outsideMap);
      const localTravBundle = path.join(rootDir, 'trav.jsbundle');
      fs.writeFileSync(
        localTravBundle,
        `console.log(1);\n//# sourceMappingURL=${relToOutside}\n`
      );
      const travRes = await fetchMetroBundle(localTravBundle);
      expect(travRes.sourceMap).toBeNull();

      const localLinkBundle = path.join(rootDir, 'link.jsbundle');
      fs.writeFileSync(localLinkBundle, `console.log(1);\n//# sourceMappingURL=linked.map\n`);
      const linkRes = await fetchMetroBundle(localLinkBundle);
      expect(linkRes.sourceMap).toBeNull();

      const localHttpBundle = path.join(rootDir, 'remote.jsbundle');
      fs.writeFileSync(
        localHttpBundle,
        `console.log(1);\n//# sourceMappingURL=http://127.0.0.1:${internalServer.port}/secret.map\n`
      );
      const remoteLocalRes = await fetchMetroBundle(localHttpBundle);
      expect(remoteLocalRes.sourceMap).toBeNull();
      expect(internalHitCount).toBe(0);

      // resolveMetroBundleAssets rejects .., separator, and symlink escapes
      const symAssetDir = path.join(rootDir, 'evil-assets');
      fs.symlinkSync(outsideDir, symAssetDir);
      const assetCode = `
        registerAsset({ httpServerLocation: "/assets/../../etc", name: "passwd", type: "txt" });
        registerAsset({ httpServerLocation: "/assets/images", name: "../escape", type: "png" });
        registerAsset({ httpServerLocation: "/assets/images", name: "ok", type: "png/../../x" });
        registerAsset({ httpServerLocation: "/assets/evil-assets", name: "secret", type: "map" });
        registerAsset({ httpServerLocation: "/assets/images", name: "good-icon", type: "png" });
      `;
      const resolved = resolveMetroBundleAssets(assetCode, { projectRoot: rootDir });
      expect(resolved.map((a) => a.name)).toEqual(['good-icon']);
    } finally {
      metroServer.stop(true);
      internalServer.stop(true);
    }
  });

  test('P1-12 & P1-13: prelude folds stubPackages/libraryManifests, handles URL fetch, IPv6 remap, boundary scan, inline fn warning, and binary HMR frames', async () => {
    // 1. Project with library manifest, stub package, and app config precedence
    const projDir = makeTempDir('op-metro-prelude-');
    fs.mkdirSync(path.join(projDir, 'node_modules', 'rn-maps'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, 'node_modules', 'rn-maps', 'package.json'),
      JSON.stringify({
        name: 'rn-maps',
        version: '1.0.0',
        openpeach: {
          modules: { LibMod: 'noop', SharedMod: 'noop' },
          views: { AppView: 'noop' },
        },
      })
    );
    fs.mkdirSync(path.join(projDir, 'node_modules', 'openpeach-stub-rn-maps'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(projDir, 'node_modules', 'openpeach-stub-rn-maps', 'stub-mod.js'),
      'module.exports = {};'
    );
    fs.writeFileSync(
      path.join(projDir, 'node_modules', 'openpeach-stub-rn-maps', 'package.json'),
      JSON.stringify({
        name: 'openpeach-stub-rn-maps',
        version: '1.0.0',
        openpeach: {
          target: 'rn-maps',
          modules: { SharedMod: './stub-mod.js' },
        },
      })
    );
    fs.writeFileSync(path.join(projDir, 'app-view.js'), 'module.exports = {};');
    fs.writeFileSync(
      path.join(projDir, 'openpeach.config.ts'),
      `export default {
        packages: {
          'rn-maps': { views: { AppView: './app-view.js' } },
        },
      };\n`
    );
    const localBundle = path.join(projDir, 'index.jsbundle');
    fs.writeFileSync(localBundle, 'globalThis.__RAN__ = true;\n');

    const fetched = await fetchMetroBundle(localBundle, { projectRoot: projDir });
    const g1: Record<string, unknown> = {};
    new Function('globalThis', fetched.prelude)(g1);
    const resolvePkg = g1.__openpeachResolvePackageStub as (
      p: string,
      k: string,
      n: string
    ) => { stubKind: string; file?: string } | null;
    expect(resolvePkg('rn-maps', 'view', 'AppView')?.file).toBe(path.join(projDir, 'app-view.js'));
    expect(resolvePkg('rn-maps', 'module', 'SharedMod')?.file).toBe(
      path.join(projDir, 'node_modules', 'openpeach-stub-rn-maps', 'stub-mod.js')
    );
    expect(resolvePkg('rn-maps', 'module', 'LibMod')?.stubKind).toBe('noop');

    // 2. Prelude runtime: fetch(new URL(...)), IPv6 remap, malformed target, boundary while scan, inline fn warning
    const prelude = buildOpenPeachConfigPrelude(
      {
        network: {
          remap: {
            '[::1]': '127.0.0.1',
            'api.bad.local': 'http://[::1',
            'api.good.local': '127.0.0.1:7777',
          },
        },
        modules: {
          './foo': { inline: { fromShort: true } },
          'foo/bar': { inline: { fromLong: true } },
          analytics: { inline: { version: 2, track: () => 'ok' } },
        },
      },
      { platform: 'ios' }
    );

    const seenFetchInputs: unknown[] = [];
    const g2: Record<string, unknown> = {
      URL,
      Request,
      fetch: (input: unknown) => {
        seenFetchInputs.push(input);
        return Promise.resolve({ ok: true });
      },
    };
    const origWarn = console.warn;
    const warnCalls: string[] = [];
    console.warn = (...a: unknown[]) => warnCalls.push(a.map(String).join(' '));
    try {
      new Function('globalThis', prelude)(g2);
    } finally {
      console.warn = origWarn;
    }

    const applyRemap = g2.__openpeachApplyNetworkRemap as (u: string) => string;
    expect(applyRemap('http://[::1]:8080/ping')).toBe('http://127.0.0.1:8080/ping');
    expect(applyRemap('http://api.bad.local/ping')).toBe('http://api.bad.local/ping');

    const wrappedFetch = g2.fetch as (input: unknown) => Promise<unknown>;
    await wrappedFetch(new URL('https://api.good.local/v2/items'));
    expect(seenFetchInputs[0] instanceof URL).toBe(true);
    expect((seenFetchInputs[0] as URL).href).toBe('https://127.0.0.1:7777/v2/items');

    const resolveMod = g2.__openpeachResolveModuleOverride as (
      p: string
    ) => { matched: boolean; exports?: Record<string, unknown> };
    // Boundary scan must skip non-boundary `my-foo/` and match `/foo`!
    expect(resolveMod('pkg/my-foo/foo.ts')).toEqual({
      matched: true,
      exports: { fromShort: true },
    });
    // Normalized length: `foo/bar` (len 7) beats `./foo` (normalized len 3)
    expect(resolveMod('node_modules/foo/bar/index.js')).toEqual({
      matched: true,
      exports: { fromLong: true },
    });
    // Inline function export warning recorded & callable stub preserved
    const analyticsMod = resolveMod('analytics');
    expect(analyticsMod.matched).toBe(true);
    expect(analyticsMod.exports?.version).toBe(2);
    expect(typeof analyticsMod.exports?.track).toBe('function');
    expect((g2.__OPENPEACH_CONFIG_WARNINGS__ as string[]).length).toBe(1);
    expect(warnCalls.some((w) => w.includes('analytics'))).toBe(true);

    // 3. Binary Uint8Array / Buffer HMR frame decoding
    const binaryUpdates: MetroHmrUpdateEvent[] = [];
    class MockBinaryWebSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 1;
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      constructor(public url: string) {
        queueMicrotask(() => {
          this.emit('open', {});
          const bytes = new TextEncoder().encode(
            JSON.stringify({
              type: 'update',
              body: { revisionId: 'bin-rev-1', added: [], modified: [], deleted: [] },
            })
          );
          this.emit('message', { data: bytes });
        });
      }
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((f) => f !== fn)
        );
      }
      send() {}
      close() {
        this.readyState = 3;
        this.emit('close', { code: 1000, reason: '', wasClean: true });
      }
      private emit(type: string, ev: unknown) {
        for (const fn of this.listeners.get(type) ?? []) fn(ev);
      }
    }

    const hmr = connectMetroHmr(
      'http://127.0.0.1:8081',
      { onUpdate: (u) => binaryUpdates.push(u) },
      { WebSocketImpl: MockBinaryWebSocket as unknown as typeof WebSocket }
    );
    await new Promise((r) => setTimeout(r, 20));
    hmr.close();
    expect(binaryUpdates.length).toBe(1);
    expect(binaryUpdates[0]?.revisionId).toBe('bin-rev-1');
  });
});
