import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { Component, useRef, useState, type ReactNode } from 'react';
import {
  SUPPORTED_FABRIC_COMPONENT_VIEWS,
  createFabricBridge,
  isSupportedFabricComponentView,
  resolveFabricComponentView,
  resolveReactNativePipeline,
} from '../src/fabric-bridge.ts';
import {
  createFabricRoot,
  loadReactFabricRenderer,
  renderFabricRoot,
  resolveUpstreamReactFabricPath,
  type ReactFabricHostComponent,
} from '../src/fabric-renderer.ts';
import { SafeAreaView, Text, TextInput, TouchableOpacity, View } from '../src/index.ts';
import { OP_FIELD } from '../../core/src/scene-commit-format.ts';
import type { SceneNodeInput } from '../../core/src/scene.ts';

type AnyComp = React.ComponentType<Record<string, unknown>>;
const RNView = View as unknown as AnyComp;
const RNSafeAreaView = SafeAreaView as unknown as AnyComp;
const RNText = Text as unknown as AnyComp;
const RNTextInput = TextInput as unknown as AnyComp;
const RNTouchableOpacity = TouchableOpacity as unknown as AnyComp;

function collectNodes(node: SceneNodeInput | null, out: SceneNodeInput[] = []): SceneNodeInput[] {
  if (!node) return out;
  out.push(node);
  for (const child of node.children ?? []) {
    collectNodes(child, out);
  }
  return out;
}

describe('Phase 3b Fabric Bridge (nativeFabricUIManager + __turboModuleProxy -> SceneCommitApplier)', () => {
  test('resolveReactNativePipeline resolves unified framework pipeline by capability and explicit option', () => {
    expect(resolveReactNativePipeline({ env: {} })).toEqual({
      pipeline: 'framework',
      reason: 'default:framework',
    });
    expect(resolveReactNativePipeline({ env: {}, hasFabricRuntime: true })).toEqual({
      pipeline: 'framework',
      reason: 'capability:fabric-runtime',
    });
    expect(resolveReactNativePipeline({ explicitPipeline: 'framework' })).toEqual({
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
    for (const viewName of [
      'RCTViewComponentView',
      'RCTParagraphComponentView',
      'RCTScrollViewComponentView',
      'RCTImageComponentView',
      'RCTTextInputComponentView',
      'RCTRootComponentView',
      'RNCSafeAreaView',
      'RNSScreen',
      'RNSScreenStack',
      'RNSScreenStackHeaderConfig',
    ] as const) {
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

  test('registers and mounts all 24 core RN + native-package Fabric component views cleanly', () => {
    const required24Views = [
      'View',
      'Text',
      'RawText',
      'Image',
      'ScrollView',
      'TextInput',
      'Switch',
      'ActivityIndicator',
      'ModalHostView',
      'SafeAreaProvider',
      'SafeAreaView',
      'RNSScreenStack',
      'RNSScreen',
      'RNSScreenStackHeaderConfig',
      'RNGestureHandlerRootView',
      'RNSVGSvgView',
      'RNSVGPath',
      'RNSVGGroup',
      'RNSVGCircle',
      'RNSVGRect',
      'RNSVGText',
      'ExpoImage',
      'ExpoLinearGradient',
      'ExpoBlurView',
    ] as const;

    for (const viewName of required24Views) {
      expect(SUPPORTED_FABRIC_COMPONENT_VIEWS).toContain(viewName);
      expect(isSupportedFabricComponentView(viewName)).toBe(true);
      expect(resolveFabricComponentView(viewName)).toBe(viewName);
    }

    // Verify canonical aliases also resolve cleanly
    expect(resolveFabricComponentView('RCTSwitch')).toBe('Switch');
    expect(resolveFabricComponentView('RCTActivityIndicatorView')).toBe('ActivityIndicator');
    expect(resolveFabricComponentView('RCTModalHostView')).toBe('ModalHostView');
    expect(resolveFabricComponentView('RNCSafeAreaProvider')).toBe('SafeAreaProvider');
    expect(resolveFabricComponentView('ExpoImageView')).toBe('ExpoImage');

    // Mount every single view in SUPPORTED_FABRIC_COMPONENT_VIEWS into SceneCommitApplier
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const ui = bridge.nativeFabricUIManager;

    const rootNode = ui.createNode(1, 'RCTRootComponentView', 1, {
      style: { width: 393, height: 852, backgroundColor: '#ffffff' },
    });

    let tag = 2;
    for (const viewName of SUPPORTED_FABRIC_COMPONENT_VIEWS) {
      if (viewName === 'RCTRootComponentView') continue;
      const props: Record<string, unknown> = {
        style: { width: 100, height: 24 },
      };
      if (viewName === 'Text' || viewName === 'RawText' || viewName === 'RCTParagraphComponentView' || viewName === 'RNSVGText') {
        props.text = `label:${viewName}`;
      } else if (viewName === 'RNSScreenStackHeaderConfig') {
        props.title = 'NavHeader';
      } else if (viewName === 'Image' || viewName === 'ExpoImage' || viewName === 'RCTImageComponentView') {
        props.source = { uri: `https://example.com/${viewName}.png` };
        props.contentFit = 'cover';
      } else if (viewName === 'TextInput' || viewName === 'RCTTextInputComponentView') {
        props.placeholder = `input:${viewName}`;
      } else if (viewName === 'Switch') {
        props.value = true;
      } else if (viewName === 'ActivityIndicator') {
        props.animating = true;
      } else if (viewName === 'ModalHostView') {
        props.visible = true;
      } else if (viewName === 'ExpoLinearGradient') {
        props.colors = ['#3b82f6', '#1d4ed8'];
      }
      const node = ui.createNode(tag, viewName, 1, props, { tag, viewName });
      ui.appendChild(rootNode, node);
      tag += 2;
    }

    const childSet = ui.createChildSet(1);
    ui.appendChildToSet(childSet, rootNode);
    ui.completeRoot(1, childSet);

    const stats = bridge.getStats();
    expect(stats.layerCount).toBe(SUPPORTED_FABRIC_COMPONENT_VIEWS.length);
    for (const viewName of SUPPORTED_FABRIC_COMPONENT_VIEWS) {
      expect(stats.mountedViewTypes[viewName]).toBe(1);
    }

    const scene = bridge.toSceneInput();
    expect(scene).not.toBeNull();
    const allNodes = collectNodes(scene);
    expect(allNodes.length).toBe(SUPPORTED_FABRIC_COMPONENT_VIEWS.length);
    const texts = allNodes.filter((n) => n.type === 'Text').map((n) => n.text);
    expect(texts).toContain('label:Text');
    expect(texts).toContain('label:RawText');
    expect(texts).toContain('label:RNSVGText');
    expect(texts).toContain('NavHeader');

    const images = allNodes.filter((n) => n.type === 'Image').map((n) => n.imagePath);
    expect(images).toContain('https://example.com/Image.png');
    expect(images).toContain('https://example.com/ExpoImage.png');
    expect(images).toContain('https://example.com/RCTImageComponentView.png');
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
    expect(bridge.getTrackedTagCount()).toBe(0);
  });

  test('implements complete nativeFabricUIManager ABI, Yoga ShadowTree SafeAreaView layout, and compositor OPCM sink', () => {
    const compositorCommits: Uint8Array[] = [];
    const bridge = createFabricBridge({
      viewport: { width: 393, height: 852, scale: 3 },
      safeAreaInsets: { top: 59, right: 0, bottom: 34, left: 0 },
      compositor: {
        commitAndRender(bytes) {
          compositorCommits.push(bytes.slice());
          return 0;
        },
      },
    });
    const ui = bridge.nativeFabricUIManager;

    // Verify complete ABI table presence
    for (const method of [
      'createNode',
      'cloneNode',
      'cloneNodeWithNewChildren',
      'cloneNodeWithNewProps',
      'cloneNodeWithNewChildrenAndProps',
      'appendChild',
      'appendChildToSet',
      'createChildSet',
      'completeRoot',
      'dispatchCommand',
      'measure',
      'measureInWindow',
      'measureLayout',
      'setJSResponder',
      'clearJSResponder',
      'findShadowNodeByTag_DEPRECATED',
      'registerEventHandler',
    ] as const) {
      expect(typeof ui[method]).toBe('function');
    }

    // Build a Yoga flex tree with SafeAreaView inset propagation (no manual top/left coords!)
    const safeArea = ui.createNode(20, 'RNCSafeAreaView', 1, {
      style: { flex: 1, flexDirection: 'column', paddingHorizontal: 16 },
    });
    const header = ui.createNode(22, 'RCTViewComponentView', 1, {
      style: { height: 48 },
    });
    const scroll = ui.createNode(24, 'RCTScrollViewComponentView', 1, {
      style: { flex: 1, paddingTop: 12 },
    });
    const contentBox = ui.createNode(26, 'RCTViewComponentView', 1, {
      style: { height: 120 },
    });

    ui.appendChild(scroll, contentBox);
    ui.appendChild(safeArea, header);
    ui.appendChild(safeArea, scroll);
    ui.completeRoot(1, [safeArea]);

    // Compositor sink received the OPCM commit
    expect(compositorCommits.length).toBe(1);
    expect(compositorCommits[0]!.byteLength).toBeGreaterThan(24);

    // Yoga ShadowTree propagated SafeAreaView top=59 inset + paddingHorizontal=16 to `header`
    let measuredHeader: number[] = [];
    ui.measure(header, (x, y, w, h, pageX, pageY) => {
      measuredHeader = [x, y, w, h, pageX, pageY];
    });
    expect(measuredHeader).toEqual([16, 59, 361, 48, 16, 59]);

    let windowBox: number[] = [];
    ui.measureInWindow(contentBox, (x, y, w, h) => {
      windowBox = [x, y, w, h];
    });
    // safeArea.top (59) + header (48) + contentBox.marginTop (12) = 119
    expect(windowBox).toEqual([16, 119, 361, 120]);

    let relLayout: number[] = [];
    let failed = false;
    ui.measureLayout(
      contentBox,
      safeArea,
      () => {
        failed = true;
      },
      (left, top, width, height) => {
        relLayout = [left, top, width, height];
      },
    );
    expect(failed).toBe(false);
    expect(relLayout).toEqual([16, 119, 361, 120]);

    // findShadowNodeByTag_DEPRECATED, setJSResponder / clearJSResponder, dispatchCommand
    expect(ui.findShadowNodeByTag_DEPRECATED(22)?.reactTag).toBe(22);
    expect(ui.findShadowNodeByTag_DEPRECATED(9999)).toBeNull();

    ui.setJSResponder(header, true);
    expect(bridge.getJSResponder()).toEqual({ reactTag: 22, blockNativeResponder: true });
    ui.clearJSResponder();
    expect(bridge.getJSResponder()).toBeNull();

    ui.dispatchCommand(scroll, 'scrollTo', [0, 80, true]);
    expect(bridge.getDispatchedCommands().length).toBe(1);
    expect(bridge.getDispatchedCommands()[0]!.commandName).toBe('scrollTo');
    expect(compositorCommits.length).toBe(2);
  });

  test('resolves upstream ReactFabric-prod.js when present and falls back cleanly to vendored ReactFabric host with FabricEventEmitter', () => {
    // 1. Path resolution on synthetic project dir with ReactFabric-prod.js
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-reactfabric-'));
    try {
      expect(resolveUpstreamReactFabricPath({ projectDir: tmpDir, maxParentLevels: 0 })).toBeNull();

      const implDir = path.join(
        tmpDir,
        'node_modules',
        'react-native',
        'Libraries',
        'Renderer',
        'implementations',
      );
      fs.mkdirSync(implDir, { recursive: true });
      const prodFile = path.join(implDir, 'ReactFabric-prod.js');
      fs.writeFileSync(prodFile, 'throw new Error("React 18 internals not present in host");\n');

      const found = resolveUpstreamReactFabricPath({ projectDir: tmpDir, maxParentLevels: 0 });
      expect(found).toBe(prodFile);

      const probeBridge = createFabricBridge();
      const loaded = loadReactFabricRenderer(probeBridge, {
        projectDir: tmpDir,
        maxParentLevels: 0,
      });
      expect(loaded.resolvedUpstreamPath).toBe(prodFile);
      expect(loaded.mode).toBe('vendored-fabric-host');
      expect(loaded.upstreamFallbackReason).toContain('React 18 internals');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 2. Interactive ReactFabric mount + FabricEventEmitter synthetic event round-trip
    let buttonTag = -1;
    let inputTag = -1;

    function InteractiveApp() {
      const [query, setQuery] = useState('initial');
      const [count, setCount] = useState(0);
      const btnRef = useRef<ReactFabricHostComponent | null>(null);
      const inputRef = useRef<ReactFabricHostComponent | null>(null);

      return React.createElement(
        RNSafeAreaView,
        { style: { flex: 1, backgroundColor: '#ffffff' } },
        React.createElement(RNTextInput, {
          ref: (inst: ReactFabricHostComponent | null) => {
            inputRef.current = inst;
            if (inst) inputTag = inst._nativeTag;
          },
          value: query,
          onChangeText: setQuery,
          style: { height: 44 },
        }),
        React.createElement(
          RNTouchableOpacity,
          {
            ref: (inst: ReactFabricHostComponent | null) => {
              btnRef.current = inst;
              if (inst) buttonTag = inst._nativeTag;
            },
            onPress: () => setCount((c) => c + 1),
            style: { height: 48 },
          },
          React.createElement(RNText, null, `${query}:${count}`),
        ),
      );
    }

    const root = renderFabricRoot(React.createElement(InteractiveApp), {
      window: { width: 393, height: 852, scale: 3 },
      safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
    });

    try {
      expect(root.getErrors()).toEqual([]);
      expect(root.bridge.eventEmitter.hasHandler()).toBe(true);
      expect(buttonTag).toBeGreaterThan(0);
      expect(inputTag).toBeGreaterThan(0);

      const initialTexts = collectNodes(root.bridge.toSceneInput())
        .filter((n) => n.type === 'Text')
        .map((n) => n.text);
      expect(initialTexts).toContain('initial:0');

      // Dispatch topChangeText & topPress through FabricEventEmitter -> ReactFabric
      expect(root.bridge.eventEmitter.receiveEvent(inputTag, 'topChangeText', 'fabric')).toBe(true);
      expect(root.bridge.eventEmitter.receiveEvent(buttonTag, 'topPress', {})).toBe(true);

      const updatedTexts = collectNodes(root.bridge.toSceneInput())
        .filter((n) => n.type === 'Text')
        .map((n) => n.text);
      expect(updatedTexts).toContain('fabric:1');
    } finally {
      root.unmount();
    }
    expect(root.bridge.getTrackedTagCount()).toBe(0);
    expect(root.bridge.getStats().layerCount).toBe(0);
  });

  test('edge path: ErrorBoundary throw, measureLayout on unmounted tag, and unmount/remount tear down shadow nodes with zero leaked Fabric IDs', () => {
    class TestErrorBoundary extends Component<
      { children: ReactNode },
      { hasError: boolean; message: string }
    > {
      constructor(props: { children: ReactNode }) {
        super(props);
        this.state = { hasError: false, message: '' };
      }
      static getDerivedStateFromError(error: Error) {
        return { hasError: true, message: error.message };
      }
      override render() {
        if (this.state.hasError) {
          return React.createElement(
            RNView,
            { style: { height: 60 } },
            React.createElement(RNText, null, `Recovered: ${this.state.message}`),
          );
        }
        return this.props.children;
      }
    }

    let doomedTag = -1;
    let triggerCrash: (() => void) | null = null;

    function CrashableScreen() {
      const [shouldCrash, setShouldCrash] = useState(false);
      triggerCrash = () => setShouldCrash(true);
      if (shouldCrash) {
        throw new Error('boom-in-render');
      }
      return React.createElement(
        RNView,
        {
          ref: (inst: ReactFabricHostComponent | null) => {
            if (inst) doomedTag = inst._nativeTag;
          },
          style: { height: 100 },
        },
        React.createElement(RNText, null, 'Healthy'),
      );
    }

    const sharedBridge = createFabricBridge({
      viewport: { width: 393, height: 852, scale: 3 },
      safeAreaInsets: { top: 59, right: 0, bottom: 34, left: 0 },
    });

    const root1 = renderFabricRoot(
      React.createElement(TestErrorBoundary, null, React.createElement(CrashableScreen)),
      { bridge: sharedBridge },
    );

    expect(doomedTag).toBeGreaterThan(0);
    expect(sharedBridge.nativeFabricUIManager.findShadowNodeByTag_DEPRECATED(doomedTag)).not.toBeNull();

    // 1. Trigger throw inside ErrorBoundary -> catches cleanly and destroys orphaned shadow nodes
    root1.flushSync(() => {
      triggerCrash!();
    });

    expect(root1.getErrors().some((e) => e.kind === 'caught')).toBe(true);
    const recoveredTexts = collectNodes(sharedBridge.toSceneInput())
      .filter((n) => n.type === 'Text')
      .map((n) => n.text);
    expect(recoveredTexts).toContain('Recovered: boom-in-render');
    // Orphaned doomedTag was torn down cleanly
    expect(sharedBridge.nativeFabricUIManager.findShadowNodeByTag_DEPRECATED(doomedTag)).toBeNull();
    expect(sharedBridge.getLayerIdForTag(doomedTag)).toBeUndefined();

    // 2. Call measureLayout on unmounted doomedTag and nonexistent tag -> invokes onFail cleanly
    let unmountedFailCount = 0;
    let unexpectedSuccess = false;
    sharedBridge.nativeFabricUIManager.measureLayout(
      doomedTag,
      root1.rootTag,
      () => {
        unmountedFailCount += 1;
      },
      () => {
        unexpectedSuccess = true;
      },
    );
    sharedBridge.nativeFabricUIManager.measureLayout(
      999_999,
      root1.rootTag,
      () => {
        unmountedFailCount += 1;
      },
      () => {
        unexpectedSuccess = true;
      },
    );
    expect(unmountedFailCount).toBe(2);
    expect(unexpectedSuccess).toBe(false);

    // 3. Unmount root1 -> zero leaked Fabric node IDs
    root1.unmount();
    expect(sharedBridge.getStats().layerCount).toBe(0);
    expect(sharedBridge.getStats().mountedTags).toBe(0);
    expect(sharedBridge.getTrackedTagCount()).toBe(0);
    expect(sharedBridge.nativeFabricUIManager.findShadowNodeByTag_DEPRECATED(root1.rootTag)).toBeNull();

    // 4. Remount a fresh root onto the same FabricBridge and verify clean lifecycle
    const root2 = renderFabricRoot(
      React.createElement(
        RNView,
        { style: { flex: 1 } },
        React.createElement(RNText, null, 'Remounted OK'),
      ),
      { bridge: sharedBridge },
    );
    const remountTexts = collectNodes(sharedBridge.toSceneInput())
      .filter((n) => n.type === 'Text')
      .map((n) => n.text);
    expect(remountTexts).toContain('Remounted OK');
    expect(sharedBridge.getStats().layerCount).toBeGreaterThan(0);

    root2.unmount();
    expect(sharedBridge.getStats().layerCount).toBe(0);
    expect(sharedBridge.getStats().mountedTags).toBe(0);
    expect(sharedBridge.getTrackedTagCount()).toBe(0);
  });

  test('executes loadable upstream ReactFabric-prod.js render/unmount/events directly and falls back cleanly on runtime throw', () => {
    const g = globalThis as Record<string, unknown>;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-upstream-fabric-'));
    const tmpFallbackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-upstream-throw-'));
    const telemetryKey = '__openpeachUpstreamFabricTestTelemetry';

    try {
      // 1. Loadable upstream ReactFabric-prod.js fixture exercising nativeFabricUIManager directly
      const implDir = path.join(
        tmpDir,
        'node_modules',
        'react-native',
        'Libraries',
        'Renderer',
        'implementations',
      );
      fs.mkdirSync(implDir, { recursive: true });
      const prodFile = path.join(implDir, 'ReactFabric-prod.js');
      fs.writeFileSync(
        prodFile,
        `
const telemetry = (globalThis.${telemetryKey} = {
  renderCalls: 0,
  unmountCalls: 0,
  events: [],
  sawGlobalsInLoad: Boolean(globalThis.nativeFabricUIManager && globalThis.__turboModuleProxy && globalThis.RN$Bridgeless === true),
  sawGlobalsInRender: false,
  sawGlobalsInUnmount: false,
});

globalThis.nativeFabricUIManager.registerEventHandler((target, type, payload) => {
  telemetry.events.push({ target, type, payload });
});

exports.render = function render(element, containerTag) {
  telemetry.renderCalls += 1;
  const ui = globalThis.nativeFabricUIManager;
  telemetry.sawGlobalsInRender = Boolean(ui && globalThis.__turboModuleProxy && globalThis.RN$Bridgeless === true);
  const viewNode = ui.createNode(
    102,
    'RCTView',
    containerTag,
    { style: { width: 200, height: 60, backgroundColor: '#112233' } },
    { kind: 'upstream-target', tag: 102 },
  );
  const textNode = ui.createNode(
    104,
    'RCTText',
    containerTag,
    { text: 'From Upstream ReactFabric', style: { width: 200, height: 24 } },
    null,
  );
  ui.appendChild(viewNode, textNode);
  const childSet = ui.createChildSet(containerTag);
  ui.appendChildToSet(childSet, viewNode);
  ui.completeRoot(containerTag, childSet);
};

exports.unmountComponentAtNode = function unmountComponentAtNode(containerTag) {
  telemetry.unmountCalls += 1;
  const ui = globalThis.nativeFabricUIManager;
  telemetry.sawGlobalsInUnmount = Boolean(ui && globalThis.__turboModuleProxy && globalThis.RN$Bridgeless === true);
  ui.completeRoot(containerTag, []);
};
`,
      );

      expect(g.nativeFabricUIManager).toBeUndefined();

      const upstreamRoot = createFabricRoot({
        projectDir: tmpDir,
        maxParentLevels: 0,
        window: { width: 393, height: 852, scale: 3 },
      });
      expect(upstreamRoot.rendererMode).toBe('upstream');
      expect(upstreamRoot.resolvedUpstreamPath).toBe(prodFile);
      expect(upstreamRoot.upstreamFallbackReason).toBeNull();
      // Globals must be restored cleanly after loadReactFabricRenderer
      expect(g.nativeFabricUIManager).toBeUndefined();

      const scene = upstreamRoot.render(React.createElement(RNView, null));
      // Globals must be restored cleanly after render()
      expect(g.nativeFabricUIManager).toBeUndefined();
      expect(upstreamRoot.rendererMode).toBe('upstream');

      const telemetry = g[telemetryKey] as {
        renderCalls: number;
        unmountCalls: number;
        events: Array<{ target: unknown; type: string; payload: unknown }>;
        sawGlobalsInLoad: boolean;
        sawGlobalsInRender: boolean;
        sawGlobalsInUnmount: boolean;
      };
      expect(telemetry.sawGlobalsInLoad).toBe(true);
      expect(telemetry.sawGlobalsInRender).toBe(true);
      expect(telemetry.renderCalls).toBe(1);
      expect(scene).not.toBeNull();

      const texts = collectNodes(upstreamRoot.bridge.toSceneInput())
        .filter((n) => n.type === 'Text')
        .map((n) => n.text);
      expect(texts).toContain('From Upstream ReactFabric');

      // Upstream's registered event handler must NOT be overwritten by wireFabricEventHandler
      expect(upstreamRoot.dispatchEvent(102, 'topPress', { source: 'upstream-test' })).toBe(true);
      expect(telemetry.events.length).toBe(1);
      expect(telemetry.events[0]).toEqual({
        target: { kind: 'upstream-target', tag: 102 },
        type: 'topPress',
        payload: { source: 'upstream-test' },
      });

      upstreamRoot.unmount();
      expect(g.nativeFabricUIManager).toBeUndefined();
      expect(telemetry.sawGlobalsInUnmount).toBe(true);
      expect(telemetry.unmountCalls).toBe(1);
      expect(upstreamRoot.bridge.getTrackedTagCount()).toBe(0);
      expect(upstreamRoot.bridge.getStats().layerCount).toBe(0);

      // 2. Upstream fixture that throws at render() time -> clean fallback to vendored-fabric-host
      const fallbackImplDir = path.join(
        tmpFallbackDir,
        'node_modules',
        'react-native',
        'Libraries',
        'Renderer',
        'implementations',
      );
      fs.mkdirSync(fallbackImplDir, { recursive: true });
      fs.writeFileSync(
        path.join(fallbackImplDir, 'ReactFabric-prod.js'),
        `
exports.render = function render() {
  throw new Error('Synthetic host missing RN$registerCallableModule');
};
exports.unmountComponentAtNode = function unmountComponentAtNode() {};
`,
      );

      const fallbackRoot = createFabricRoot({
        projectDir: tmpFallbackDir,
        maxParentLevels: 0,
        window: { width: 393, height: 852, scale: 3 },
      });
      expect(fallbackRoot.rendererMode).toBe('upstream');

      fallbackRoot.render(
        React.createElement(
          RNView,
          { style: { flex: 1 } },
          React.createElement(RNText, null, 'Fallback Rendered OK'),
        ),
      );
      expect(fallbackRoot.rendererMode).toBe('vendored-fabric-host');
      expect(fallbackRoot.upstreamFallbackReason).toContain('RN$registerCallableModule');
      expect(g.nativeFabricUIManager).toBeUndefined();

      const fallbackTexts = collectNodes(fallbackRoot.bridge.toSceneInput())
        .filter((n) => n.type === 'Text')
        .map((n) => n.text);
      expect(fallbackTexts).toContain('Fallback Rendered OK');

      fallbackRoot.unmount();
      expect(fallbackRoot.bridge.getTrackedTagCount()).toBe(0);
      expect(fallbackRoot.bridge.getStats().layerCount).toBe(0);
    } finally {
      delete g[telemetryKey];
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(tmpFallbackDir, { recursive: true, force: true });
    }
  });

  test('removing props (disabled, display: none, backgroundColor) on re-render clears them from shadow node and OPCM output', () => {
    let targetTag = -1;
    let pressCount = 0;
    let setActiveMode: ((cleared: boolean) => void) | null = null;

    function TogglePropsApp() {
      const [cleared, setCleared] = useState(false);
      setActiveMode = setCleared;

      const touchableProps: Record<string, unknown> = {
        ref: (inst: ReactFabricHostComponent | null) => {
          if (inst) targetTag = inst._nativeTag;
        },
        onPress: () => {
          pressCount += 1;
        },
        style: cleared
          ? { width: 140, height: 48 }
          : { width: 140, height: 48, display: 'none', backgroundColor: '#ff0000' },
      };
      if (!cleared) {
        touchableProps.disabled = true;
      }

      return React.createElement(
        RNView,
        { style: { flex: 1 } },
        React.createElement(RNTouchableOpacity, touchableProps, React.createElement(RNText, null, 'Action')),
      );
    }

    const root = renderFabricRoot(React.createElement(TogglePropsApp), {
      window: { width: 393, height: 852, scale: 3 },
    });

    try {
      expect(targetTag).toBeGreaterThan(0);
      const layerId = root.bridge.getLayerIdForTag(targetTag)!;
      expect(layerId).toBeGreaterThan(0);

      // Initial render: disabled=true, display='none', backgroundColor='#ff0000'
      const initialShadow = root.bridge.nativeFabricUIManager.findShadowNodeByTag_DEPRECATED(targetTag)!;
      expect(initialShadow.props.disabled).toBe(true);
      expect((initialShadow.props.style as Record<string, unknown>).display).toBe('none');
      expect((initialShadow.props.style as Record<string, unknown>).backgroundColor).toBe('#ff0000');

      expect(root.bridge.applier.modelValue(layerId, OP_FIELD.HIDDEN.id)).toEqual({
        type: 1,
        value: 1,
      });
      const initialLayerNode = collectNodes(root.bridge.toSceneInput()).find(
        (n) => n.key === `layer:${layerId}`,
      );
      expect(initialLayerNode?.style?.hidden).toBe(true);
      expect(initialLayerNode?.style?.backgroundColor).toBeDefined();

      // Disabled blocks press
      root.dispatchEvent(targetTag, 'topPress', {});
      expect(pressCount).toBe(0);

      // Re-render removing disabled, display: 'none', and backgroundColor
      root.flushSync(() => {
        setActiveMode!(true);
      });

      const updatedShadow = root.bridge.nativeFabricUIManager.findShadowNodeByTag_DEPRECATED(targetTag)!;
      expect('disabled' in updatedShadow.props).toBe(false);
      const updatedStyle = (updatedShadow.props.style ?? {}) as Record<string, unknown>;
      expect('display' in updatedStyle).toBe(false);
      expect('backgroundColor' in updatedStyle).toBe(false);

      // OPCM / SceneCommitApplier must clear HIDDEN back to 0 and BACKGROUND_COLOR back to transparent
      expect(root.bridge.applier.modelValue(layerId, OP_FIELD.HIDDEN.id)).toEqual({
        type: 1,
        value: 0,
      });
      expect(root.bridge.applier.modelValue(layerId, OP_FIELD.BACKGROUND_COLOR.id)).toEqual({
        type: 5,
        value: [0, 0, 0, 0],
      });
      const updatedLayerNode = collectNodes(root.bridge.toSceneInput()).find(
        (n) => n.key === `layer:${layerId}`,
      );
      expect(updatedLayerNode?.style?.hidden).toBeUndefined();
      expect(updatedLayerNode?.style?.backgroundColor).toBeUndefined();

      // Press now fires because disabled was removed
      root.dispatchEvent(targetTag, 'topPress', {});
      expect(pressCount).toBe(1);
    } finally {
      root.unmount();
    }
    expect(root.bridge.getTrackedTagCount()).toBe(0);
    expect(root.bridge.getStats().layerCount).toBe(0);
  });
});

describe('FabricRoot scenes on a shared bridge', () => {
  const textsOf = (node: SceneNodeInput | null): string[] =>
    node ? [...(node.text ? [node.text] : []), ...(node.children ?? []).flatMap(textsOf)] : [];

  test('each root reads and reports its own surface', () => {
    const alpha = createFabricRoot({});
    const betaCommits: string[][] = [];
    const beta = createFabricRoot({
      bridge: alpha.bridge,
      onCommit: (scene) => betaCommits.push(textsOf(scene)),
    });
    try {
      alpha.render(React.createElement(RNText, null, 'Alpha'));
      expect(beta.getSceneTree()).toBeNull();

      beta.render(React.createElement(RNText, null, 'Beta'));
      expect(textsOf(alpha.getSceneTree())).toEqual(['Alpha']);
      expect(textsOf(beta.getSceneTree())).toEqual(['Beta']);
      expect(betaCommits.at(-1)).toEqual(['Beta']);
    } finally {
      beta.unmount();
      alpha.unmount();
    }
  });
});

describe('completeRoot root kind transitions', () => {
  test('a surface can switch between an explicit RCTRootComponentView and implicit children', () => {
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const ui = bridge.nativeFabricUIManager;
    const box = (tag: number, color: string) =>
      ui.createNode(tag, 'RCTView', 1, { style: { width: 10, height: 10, backgroundColor: color } });
    const colors = () => (bridge.toSceneInput()?.children ?? []).map((c) => c.style?.backgroundColor);

    const explicitRoot = ui.createNode(101, 'RCTRootComponentView', 1, { style: { width: 393, height: 852 } });
    ui.appendChild(explicitRoot, box(103, '#ff0000'));
    ui.completeRoot(1, [explicitRoot]);
    expect(colors()).toEqual(['rgba(255, 0, 0, 1)']);

    const implicitChild = box(105, '#00ff00');
    ui.completeRoot(1, [implicitChild]);
    ui.completeRoot(1, [implicitChild]);
    expect(colors()).toEqual(['rgba(0, 255, 0, 1)']);
    expect(bridge.getStats().layerCount).toBe(2);

    const nextRoot = ui.createNode(107, 'RCTRootComponentView', 1, { style: { width: 393, height: 852 } });
    ui.appendChild(nextRoot, box(109, '#0000ff'));
    ui.completeRoot(1, [nextRoot]);
    expect(colors()).toEqual(['rgba(0, 0, 255, 1)']);
    expect(bridge.getStats().layerCount).toBe(2);

    ui.completeRoot(1, []);
    expect(bridge.getStats().layerCount).toBe(0);
  });
});
