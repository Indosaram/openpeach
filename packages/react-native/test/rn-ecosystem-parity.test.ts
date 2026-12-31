import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import {
  NitroDisposedError,
  NitroHybridObjectRegistry,
  NitroHybridViewRegistry,
  discoverNitrogenSources,
  installGlobalNitroProxy,
} from '../src/nitro-host.ts';
import { discoverNativePackages } from '../src/autolinking.ts';
import { installUpstreamRNAppRegistry } from '../src/fabric-renderer.ts';
import {
  ContextMenu,
  GlassContainer,
  GlassView,
  LiquidGlassContainerView,
  LiquidGlassView,
  SymbolView,
  authenticateAsync,
  buildIOSContextMenuScene,
  buildIOSMicrophonePermissionPromptScene,
  buildIOSPasscodePromptScene,
  getBackgroundColorAsync,
  isLiquidGlassAvailable,
  requestMicrophonePermissionsAsync,
  setBackgroundColorAsync,
  setMockLocalAuthentication,
  setUserInterfaceStyleAsync,
  getSystemUiUserInterfaceStyle,
} from '../src/runtime/ios-system-prompts.ts';
import {
  evaluateCSSKeyframesStyle,
  evaluateCSSTransitionStyle,
} from '../src/runtime/reanimated.ts';
import {
  buildOneStaticConfig,
  detectOneConfig,
  probeOneDevServer,
  resolveOneDevBundleUrl,
} from '../src/one-adapter.ts';

describe('Epic 2.4: Nitro Modules, Upstream RN E2E, 7 iOS Controls, Reanimated 4 CSS & One Adapter', () => {
  test('Nitro HybridObject identity, Promise/callback marshalling, disposal guard, and HybridView mount/unmount', async () => {
    let disposedCount = 0;
    const objects = new NitroHybridObjectRegistry();
    objects.registerFactory('MathTurbo', () => ({
      name: 'MathTurbo',
      memorySize: 128,
      properties: { precision: 2 },
      methods: {
        add: (a: number, b: number) => a + b,
        addAsync: async (a: number, b: number) => a + b,
        computeWithCallback: (x: number, cb: (res: number) => void) => cb(x * 2),
      },
      onDispose: () => {
        disposedCount += 1;
      },
    }));

    const proxy = installGlobalNitroProxy(objects);
    const a = proxy.createHybridObject('MathTurbo');
    const b = proxy.createHybridObject('MathTurbo');

    expect(a.equals(a)).toBe(true);
    expect(a.equals(b)).toBe(false);
    expect((a.add as any)(3, 4)).toBe(7);
    expect(await (a.addAsync as any)(10, 15)).toBe(25);

    let cbVal = 0;
    (a.computeWithCallback as any)(21, (v: number) => {
      cbVal = v;
    });
    expect(cbVal).toBe(42);
    expect(a.precision).toBe(2);
    a.precision = 4;
    expect(a.precision).toBe(4);

    a.dispose();
    expect(a.isDisposed()).toBe(true);
    expect(disposedCount).toBe(1);
    expect(() => (a.add as any)(1, 2)).toThrow(NitroDisposedError);

    // HybridView lifecycle
    const views = new NitroHybridViewRegistry(objects);
    views.registerView({
      viewName: 'NitroCameraView',
      createHybridRef: () => ({ name: 'NitroCameraViewRef', methods: { focus: () => true } }),
      renderScene: (props) => ({
        type: 'View',
        testID: String(props.testID ?? 'nitro-cam'),
        style: { width: Number(props.width ?? 200), height: 150 },
        children: [],
      }),
    });
    const mounted = views.mountView('NitroCameraView', { testID: 'cam-1', width: 320 });
    expect(mounted.getSceneNode().testID).toBe('cam-1');
    expect(views.getMountedCount()).toBe(1);
    mounted.updateProps({ width: 360 });
    expect(mounted.getSceneNode().style?.width).toBe(360);
    mounted.unmount();
    expect(views.getMountedCount()).toBe(0);
    expect(mounted.hybridRef.isDisposed()).toBe(true);
  });

  test('discoverNitrogenSources and autolinking detect nitrogen.json and generated Swift/C++ files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-nitro-pkg-'));
    try {
      const pkgDir = join(dir, 'node_modules', 'react-native-nitro-demo');
      mkdirSync(join(pkgDir, 'nitrogen', 'generated', 'ios', 'swift'), { recursive: true });
      mkdirSync(join(pkgDir, 'nitrogen', 'generated', 'shared', 'c++'), { recursive: true });
      mkdirSync(join(pkgDir, 'src'), { recursive: true });
      writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'react-native-nitro-demo', version: '1.0.0' }));
      writeFileSync(join(pkgDir, 'nitrogen.json'), JSON.stringify({ cxxNamespace: ['demo'] }));
      writeFileSync(join(pkgDir, 'src', 'Demo.nitro.ts'), 'export interface Demo {}');
      writeFileSync(join(pkgDir, 'nitrogen', 'generated', 'ios', 'swift', 'HybridDemoSpec.swift'), 'protocol HybridDemoSpec {}');
      writeFileSync(join(pkgDir, 'nitrogen', 'generated', 'shared', 'c++', 'HybridDemoSpec.cpp'), 'int x = 1;');

      const discovered = discoverNitrogenSources(pkgDir);
      expect(discovered.hasNitrogenJson).toBe(true);
      expect(discovered.specFiles).toEqual(['src/Demo.nitro.ts']);
      expect(discovered.iosSwiftFiles).toHaveLength(1);
      expect(discovered.sharedCppFiles).toHaveLength(1);

      const auto = discoverNativePackages({ projectDir: dir, maxParentLevels: 0 });
      const nitroPkg = auto.packages.find((p) => p.name === 'react-native-nitro-demo');
      expect(nitroPkg).toBeDefined();
      expect(nitroPkg!.kinds).toContain('nitro-module');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('installUpstreamRNAppRegistry mounts components directly through nativeFabricUIManager & FabricRoot', () => {
    const registry = installUpstreamRNAppRegistry();
    registry.registerComponent('HelloApp', () => function HelloApp(props: { label?: string }) {
      return React.createElement('View', { testID: 'hello-root' },
        React.createElement('Text', { testID: 'hello-text' }, props.label ?? 'Hi')
      );
    });
    expect(registry.getAppKeys()).toContain('HelloApp');
    const root = registry.runApplication('HelloApp', { rootTag: 77, initialProps: { label: 'Fabric E2E' } });
    expect(root).not.toBeNull();
    const scene = root!.getSceneTree();
    expect(scene).not.toBeNull();
    expect(JSON.stringify(scene)).toContain('Fabric E2E');
    registry.unmountApplicationComponentAtRootTag(77);
    expect(registry.getMountedRoot(77)).toBeNull();
  });

  test('7 latest iOS visual controls render accurate scenes & bridges (LiquidGlass, Passcode, ContextMenu, Mic Prompt, SymbolView, SystemUI)', async () => {
    expect(isLiquidGlassAvailable()).toBe(true);
    const glassGroup = React.createElement(
      LiquidGlassContainerView,
      { spacing: 10 },
      React.createElement(LiquidGlassView, { effect: 'regular', interactive: true }),
      React.createElement(GlassContainer, { spacing: 8 }, React.createElement(GlassView, { effect: 'clear' }))
    );
    expect(React.isValidElement(glassGroup)).toBe(true);

    // Light & Dark iOS passcode prompt
    const lightPass = buildIOSPasscodePromptScene({ colorScheme: 'light', enteredDigits: 3 });
    const darkPass = buildIOSPasscodePromptScene({ colorScheme: 'dark', enteredDigits: 6 });
    expect(lightPass.testID).toBe('ios-passcode-prompt');
    expect(lightPass.style?.backgroundColor).toContain('244, 244, 248');
    expect(darkPass.style?.backgroundColor).toContain('20, 20, 24');

    setMockLocalAuthentication({ hasHardware: true, isEnrolled: true, nextSuccess: true });
    const authRes = await authenticateAsync({ promptMessage: 'Unlock Vault', colorScheme: 'dark' });
    expect(authRes.success).toBe(true);
    expect(authRes.promptScene?.testID).toBe('ios-passcode-prompt');

    // Context menu
    const ctxScene = buildIOSContextMenuScene({
      title: 'Photo Options',
      actions: [
        { title: 'Share', systemIcon: 'square.and.arrow.up' },
        { title: 'Delete', systemIcon: 'trash', destructive: true },
      ],
      colorScheme: 'dark',
    });
    expect(ctxScene.testID).toBe('ios-context-menu');
    expect(ctxScene.children).toHaveLength(3); // title + 2 actions
    expect(React.isValidElement(React.createElement(ContextMenu, { actions: [] }))).toBe(true);

    // Microphone permission prompt
    const micScene = buildIOSMicrophonePermissionPromptScene({ appName: 'VoiceNotes' });
    expect(micScene.testID).toBe('ios-microphone-permission-alert');
    const micPerm = await requestMicrophonePermissionsAsync();
    expect(micPerm.granted).toBe(true);
    expect(micPerm.promptScene.testID).toBe('ios-microphone-permission-alert');

    // expo-symbols & expo-system-ui
    const symEl = SymbolView({ name: 'sparkles', type: 'hierarchical', weight: 'semibold', size: 28 });
    expect((symEl.props as Record<string, unknown>).symbolName).toBe('sparkles');
    expect((symEl.props as Record<string, unknown>).renderingMode).toBe('hierarchical');

    await setBackgroundColorAsync('#121212');
    expect(await getBackgroundColorAsync()).toBe('#121212');
    await setUserInterfaceStyleAsync('dark');
    expect(getSystemUiUserInterfaceStyle()).toBe('dark');
  });

  test('Reanimated 4 CSS Transitions & Keyframes evaluate mid-flight numeric styles', () => {
    const midTransition = evaluateCSSTransitionStyle(
      { opacity: 0, width: 100 },
      { opacity: 1, width: 200 },
      { transitionProperty: ['opacity', 'width'], transitionDuration: '200ms', transitionTimingFunction: 'linear' },
      100
    );
    expect(midTransition.opacity).toBeCloseTo(0.5, 4);
    expect(midTransition.width).toBeCloseTo(150, 4);

    const midKeyframe = evaluateCSSKeyframesStyle(
      {
        animationName: {
          '0%': { opacity: 0, translateY: 20 },
          '100%': { opacity: 1, translateY: 0 },
        },
        animationDuration: '1s',
        animationTimingFunction: 'linear',
      },
      500
    );
    expect(midKeyframe.opacity).toBeCloseTo(0.5, 4);
    expect(midKeyframe.translateY).toBeCloseTo(10, 4);
  });

  test('One (one()) framework adapter detects vite.config.ts, resolves dev bundle URL, and probes server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-one-app-'));
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'one-demo', dependencies: { one: '^1.2.0' } }));
      writeFileSync(
        join(dir, 'vite.config.ts'),
        `import { one } from 'one/vite';\nexport default { server: { port: 8089 }, plugins: [one({ web: { defaultRenderMode: 'ssg' }, app: { key: 'MyOneApp' } })] };\n`
      );
      mkdirSync(join(dir, 'app'), { recursive: true });

      const cfg = detectOneConfig(dir);
      expect(cfg.detected).toBe(true);
      expect(cfg.configFile).toBe('vite.config.ts');
      expect(cfg.defaultRenderMode).toBe('ssg');
      expect(cfg.appKey).toBe('MyOneApp');
      expect(cfg.devPort).toBe(8089);

      expect(resolveOneDevBundleUrl('http://127.0.0.1:8089', { platform: 'ios' })).toBe(
        'http://127.0.0.1:8089/index.bundle?platform=ios&dev=true&minify=false'
      );

      const probe = await probeOneDevServer({
        port: 8089,
        fetchImpl: (async () => new Response('packager-status:running', { status: 200 })) as unknown as typeof fetch,
      });
      expect(probe.reachable).toBe(true);
      expect(probe.status).toBe(200);

      const staticPlan = buildOneStaticConfig(cfg);
      expect(staticPlan.command).toContain('one');
      expect(staticPlan.appKey).toBe('MyOneApp');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
