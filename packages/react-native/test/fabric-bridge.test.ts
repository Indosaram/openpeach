import { describe, expect, test } from 'bun:test';
import {
  SUPPORTED_FABRIC_COMPONENT_VIEWS,
  createFabricBridge,
  resolveFabricComponentView,
  resolveReactNativePipeline,
} from '../src/fabric-bridge.ts';
import type { SceneNodeInput } from '../../core/src/scene.ts';

function collectNodes(node: SceneNodeInput | null, out: SceneNodeInput[] = []): SceneNodeInput[] {
  if (!node) return out;
  out.push(node);
  for (const child of node.children ?? []) {
    collectNodes(child, out);
  }
  return out;
}

describe('Phase 3b Fabric Bridge (nativeFabricUIManager + __turboModuleProxy -> SceneCommitApplier)', () => {
  test('resolveReactNativePipeline honors OPENPEACH_PIPELINE=framework|legacy without breaking legacy default', () => {
    expect(resolveReactNativePipeline({ env: {} })).toEqual({
      pipeline: 'legacy',
      reason: 'capability:rn-legacy',
    });
    expect(resolveReactNativePipeline({ env: { OPENPEACH_PIPELINE: 'framework' } })).toEqual({
      pipeline: 'framework',
      reason: 'env:OPENPEACH_PIPELINE=framework',
    });
    expect(resolveReactNativePipeline({ env: { OPENPEACH_PIPELINE: 'legacy' }, hasFabricRuntime: true })).toEqual({
      pipeline: 'legacy',
      reason: 'env:OPENPEACH_PIPELINE=legacy',
    });
    expect(resolveReactNativePipeline({ env: {}, hasFabricRuntime: true })).toEqual({
      pipeline: 'framework',
      reason: 'capability:fabric-runtime',
    });
    expect(resolveReactNativePipeline({ explicitPipeline: 'framework', env: { OPENPEACH_PIPELINE: 'legacy' } })).toEqual({
      pipeline: 'framework',
      reason: 'explicit:framework',
    });
  });

  test('mounts all 10 Fabric component views directly into SceneCommitApplier via binary commits', () => {
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const ui = bridge.nativeFabricUIManager;

    expect(bridge.globalObject.nativeFabricUIManager).toBe(ui);
    expect(bridge.globalObject.__turboModuleProxy).toBe(bridge.turboModuleProxy);
    expect(bridge.globalObject.RN$Bridgeless).toBe(true);
    expect(bridge.jsiBridge.globalObject).toBe(bridge.globalObject);
    expect(typeof bridge.jsiBridge.imports.op_jsi.global).toBe('function');

    const rootNode = ui.createNode(1, 'RCTRootComponentView', 1, {
      style: { width: 393, height: 852, backgroundColor: '#ffffff' },
    });
    const safeArea = ui.createNode(2, 'RNCSafeAreaView', 1, {
      style: { left: 0, top: 59, width: 393, height: 759 },
    });
    const stack = ui.createNode(3, 'RNSScreenStack', 1, {
      style: { left: 0, top: 0, width: 393, height: 759 },
    });
    const screen = ui.createNode(4, 'RNSScreen', 1, {
      style: { left: 0, top: 0, width: 393, height: 759, backgroundColor: '#f5f5f7' },
    });
    const headerConfig = ui.createNode(5, 'RNSScreenStackHeaderConfig', 1, {
      title: 'Home',
      titleFontSize: 17,
      titleFontWeight: '600',
      titleColor: '#111111',
      style: { left: 0, top: 0, width: 393, height: 44 },
    });
    const scrollView = ui.createNode(6, 'RCTScrollViewComponentView', 1, {
      contentOffset: { x: 0, y: 24 },
      style: { left: 0, top: 44, width: 393, height: 715 },
    });
    const cardView = ui.createNode(7, 'RCTViewComponentView', 1, {
      style: {
        left: 16,
        top: 16,
        width: 361,
        height: 220,
        backgroundColor: '#1e293b',
        borderRadius: 16,
        opacity: 0.95,
      },
    });
    const paragraph = ui.createNode(8, 'RCTParagraphComponentView', 1, {
      text: 'Hello Fabric',
      style: { left: 16, top: 16, width: 300, height: 24, fontSize: 20, fontWeight: 'bold', color: '#ffffff' },
    });
    const image = ui.createNode(9, 'RCTImageComponentView', 1, {
      source: { uri: 'https://example.com/hero.png' },
      resizeMode: 'cover',
      style: { left: 16, top: 52, width: 120, height: 80 },
    });
    const textInput = ui.createNode(10, 'RCTTextInputComponentView', 1, {
      placeholder: 'Search...',
      style: { left: 16, top: 148, width: 329, height: 44, fontSize: 16, color: '#0f172a' },
    });

    ui.appendChild(cardView, paragraph);
    ui.appendChild(cardView, image);
    ui.appendChild(cardView, textInput);
    ui.appendChild(scrollView, cardView);
    ui.appendChild(screen, headerConfig);
    ui.appendChild(screen, scrollView);
    ui.appendChild(stack, screen);
    ui.appendChild(safeArea, stack);
    ui.appendChild(rootNode, safeArea);

    const childSet = ui.createChildSet(1);
    ui.appendChildToSet(childSet, rootNode);
    ui.completeRoot(1, childSet);

    const stats = bridge.getStats();
    expect(stats.commitCount).toBe(1);
    expect(stats.sequence).toBe(1);
    expect(stats.layerCount).toBe(10);
    for (const viewName of SUPPORTED_FABRIC_COMPONENT_VIEWS) {
      expect(stats.mountedViewTypes[viewName]).toBe(1);
    }

    const commitBytes = bridge.getLastCommitBytes();
    expect(commitBytes).not.toBeNull();
    expect(commitBytes!.byteLength).toBeGreaterThan(24);

    const scene = bridge.toSceneInput();
    expect(scene).not.toBeNull();
    const allNodes = collectNodes(scene);
    expect(allNodes.length).toBe(10);

    const texts = allNodes.filter((n) => n.type === 'Text').map((n) => n.text);
    expect(texts).toContain('Home');
    expect(texts).toContain('Hello Fabric');
    expect(texts).toContain('Search...');

    const imgNode = allNodes.find((n) => n.type === 'Image');
    expect(imgNode?.imagePath).toBe('https://example.com/hero.png');
  });

  test('supports cloneNode, incremental updates, removals, event handlers, and __turboModuleProxy', () => {
    const bridge = createFabricBridge();
    const ui = bridge.nativeFabricUIManager;

    const events: Array<{ target: unknown; type: string; payload: unknown }> = [];
    ui.registerEventHandler((target, type, payload) => {
      events.push({ target, type, payload });
    });

    const v1 = ui.createNode(10, 'RCTViewComponentView', 1, { style: { width: 100, height: 50, opacity: 1 } }, 'btn-target');
    const t1 = ui.createNode(11, 'RCTParagraphComponentView', 1, { text: 'Before', style: { width: 80, height: 20 } });
    ui.appendChild(v1, t1);
    ui.completeRoot(1, [v1]);

    expect(bridge.getStats().layerCount).toBe(3); // auto-root + v1 + t1
    expect(bridge.dispatchEvent('btn-target', 'topPress', { x: 12, y: 20 })).toBe(true);
    expect(events).toEqual([{ target: 'btn-target', type: 'topPress', payload: { x: 12, y: 20 } }]);

    // Clone with updated props and drop t1
    const v2 = ui.cloneNodeWithNewChildrenAndProps(v1, { style: { width: 140, height: 60, opacity: 0.5 } });
    const t2 = ui.cloneNodeWithNewProps(t1, { text: 'After' });
    ui.appendChild(v2, t2);
    ui.completeRoot(1, [v2]);

    const sceneAfter = bridge.toSceneInput();
    const textsAfter = collectNodes(sceneAfter)
      .filter((n) => n.type === 'Text')
      .map((n) => n.text);
    expect(textsAfter).toEqual(['After']);

    // Remove child on next commit -> destroyed from SceneCommitApplier
    const v3 = ui.cloneNodeWithNewChildren(v2);
    ui.completeRoot(1, [v3]);
    expect(bridge.getStats().layerCount).toBe(2); // auto-root + v3

    // Built-in & custom TurboModules
    const platformConst = bridge.turboModuleProxy('PlatformConstants') as {
      getConstants: () => { systemName: string };
    };
    expect(platformConst.getConstants().systemName).toBe('iOS');

    const safeAreaMod = bridge.turboModuleProxy('RNCSafeAreaContext') as {
      getConstants: () => { initialWindowMetrics: { insets: { top: number } } };
    };
    expect(safeAreaMod.getConstants().initialWindowMetrics.insets.top).toBe(59);

    bridge.registerTurboModule('ExpoHaptics', { impactAsync: () => 'ok' });
    expect((bridge.turboModuleProxy('ExpoHaptics') as { impactAsync: () => string }).impactAsync()).toBe('ok');
    expect(bridge.turboModuleProxy('NonExistentModule')).toBeNull();

    // Alias mapping
    expect(resolveFabricComponentView('RCTText')).toBe('RCTParagraphComponentView');
    expect(resolveFabricComponentView('RCTImageView')).toBe('RCTImageComponentView');
    expect(resolveFabricComponentView('UnknownCustomView')).toBe('RCTViewComponentView');

    bridge.reset();
    expect(bridge.getStats().layerCount).toBe(0);
  });
});
