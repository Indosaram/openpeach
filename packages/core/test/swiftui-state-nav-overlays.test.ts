import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime';
import { lowerSwiftUIScene, type SwiftUISceneNode } from '../src/swiftui-engine';
import { computeLayout, type NodeStyle, type SceneNodeInput } from '../src/scene';

function findSwiftNodes(
  node: SwiftUISceneNode | null | undefined,
  predicate: (n: SwiftUISceneNode) => boolean,
  acc: SwiftUISceneNode[] = [],
): SwiftUISceneNode[] {
  if (!node) return acc;
  if (predicate(node)) acc.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      findSwiftNodes(child, predicate, acc);
    }
  }
  return acc;
}

function findSceneNodes(
  node: SceneNodeInput | null | undefined,
  predicate: (n: SceneNodeInput) => boolean,
  acc: SceneNodeInput[] = [],
): SceneNodeInput[] {
  if (!node) return acc;
  if (predicate(node)) acc.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      findSceneNodes(child, predicate, acc);
    }
  }
  return acc;
}

function collectTexts(node: SwiftUISceneNode | null | undefined): string[] {
  return findSwiftNodes(node, (n) => n.type === 'Text' && typeof n.text === 'string').map((n) => n.text!);
}

function findActionIdByButtonLabel(node: SwiftUISceneNode, label: string): string {
  const buttons = findSwiftNodes(node, (n) => n.type === 'Button');
  for (const btn of buttons) {
    const texts = collectTexts(btn);
    if (texts.includes(label) && typeof btn.meta?.actionId === 'string') {
      return btn.meta.actionId;
    }
  }
  throw new Error(`Button with label "${label}" not found in scene tree`);
}

function findNavLinkActionIdByLabel(node: SwiftUISceneNode, label: string): string {
  const links = findSwiftNodes(node, (n) => n.type === 'NavigationLink');
  for (const link of links) {
    const texts = collectTexts(link);
    if (texts.includes(label) && typeof link.meta?.actionId === 'string') {
      return link.meta.actionId;
    }
  }
  throw new Error(`NavigationLink with label "${label}" not found in scene tree`);
}

describe('Todo 11 — SwiftUI Persistent @State/@Observable/@Bindable, ZStack, NavigationPath, and Unified Overlays', () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) {
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('Happy + Failure Paths: @State/@Observable/@Bindable persistence, .id() reset, ZStack, NavigationPath + navigationDestination(for:), safe removeLast clamp, unregistered fallback, and unified overlays', async () => {
    const appDir = mkdtempSync(join(tmpdir(), 'openpeach-t11-swiftui-app-'));
    const cacheDir = mkdtempSync(join(tmpdir(), 'openpeach-t11-swiftui-cache-'));
    tempDirs.push(appDir, cacheDir);

    const sourcesDir = join(appDir, 'Sources');
    mkdirSync(sourcesDir, { recursive: true });

    writeFileSync(
      join(sourcesDir, 'Todo11FixtureApp.swift'),
      `import SwiftUI

struct SheetPayload: Identifiable {
    let id: String
    let title: String
}

@Observable
final class CounterModel {
    var score: Int = 10
    var status: String = "Initial"
}

struct BindablePanel: View {
    @Bindable var model: CounterModel

    var body: some View {
        VStack {
            Text("ModelScore:\\(model.score)")
            Text("ModelStatus:\\(model.status)")
            Button("BoostModel") {
                $model.score.wrappedValue += 5
                $model.status.wrappedValue = "Updated"
            }
        }
    }
}

struct ResettableCounter: View {
    @State private var localClicks: Int = 0

    var body: some View {
        VStack {
            Text("LocalClicks:\\(localClicks)")
            Button("IncLocal") {
                localClicks += 1
            }
        }
    }
}

@main
struct Todo11FixtureApp: App {
    @State private var count: Int = 0
    @State private var model = CounterModel()
    @State private var resetToken: Int = 0
    @State private var path = NavigationPath()
    @State private var sheetItem: SheetPayload? = nil
    @State private var showFullScreen: Bool = false
    @State private var showAlert: Bool = false
    @State private var alertConfirmed: Bool = false
    @State private var showDialog: Bool = false

    var body: some Scene {
        WindowGroup {
            NavigationStack(path: $path) {
                VStack {
                    VStack {
                        Text("StateCount:\\(count)")
                        Text("PathCount:\\(path.count)")
                        Text("AlertConfirmed:\\(alertConfirmed ? "yes" : "no")")
                        Button("IncState") {
                            count += 1
                        }
                        BindablePanel(model: model)
                        ResettableCounter()
                            .id(resetToken)
                        Button("ResetChildID") {
                            resetToken += 1
                        }
                    }

                    ZStack(alignment: .bottomTrailing) {
                        Color.blue
                            .frame(width: 200, height: 120)
                        Text("BadgeLayer")
                    }

                    VStack {
                        NavigationLink("GoTo42", value: 42)
                        Button("PushUnregistered") {
                            path.append(3.14)
                        }
                        Button("OpenSheetItem") {
                            sheetItem = SheetPayload(id: "payload-1", title: "Details")
                        }
                        Button("OpenFullScreen") {
                            showFullScreen = true
                        }
                        Button("OpenAlert") {
                            showAlert = true
                        }
                        Button("OpenDialog") {
                            showDialog = true
                        }
                    }
                }
                .navigationTitle("Todo11Root")
                .navigationDestination(for: Int.self) { value in
                    VStack {
                        Text("IntDestination:\\(value)")
                        Text("DestPathCount:\\(path.count)")
                        Button("ClampRemoveLast5") {
                            path.removeLast(5)
                        }
                    }
                }
                .sheet(item: $sheetItem) { item in
                    VStack {
                        Text("SheetItemTitle:\\(item.title)")
                    }
                }
                .fullScreenCover(isPresented: $showFullScreen) {
                    VStack {
                        Text("FullScreenContent")
                    }
                }
                .alert("Confirm Delete", isPresented: $showAlert) {
                    Button("Confirm", role: .destructive) {
                        alertConfirmed = true
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("This action cannot be undone.")
                }
                .confirmationDialog("Choose Action", isPresented: $showDialog) {
                    Button("Archive") {}
                } message: {
                    Text("Select how to proceed.")
                }
            }
        }
    }
}
`,
    );

    const buildResult = buildSwiftWasmProject(appDir, {
      cacheRoot: cacheDir,
    });

    expect(existsSync(buildResult.wasmPath)).toBe(true);
    const wasmBytes = new Uint8Array(readFileSync(buildResult.wasmPath));

    const handle = await instantiateSwiftWasmApp({
      wasmBytes,
      files: {},
    });
    expect(handle.hasGenericCAbi()).toBe(true);
    expect(handle.init()).toBe(0);

    const renderScene = (): SwiftUISceneNode => {
      const rendered = handle.render(390, 844, 2) as { root: SwiftUISceneNode; runtime?: { initCount?: number } };
      expect(rendered.root).toBeDefined();
      expect(rendered.runtime?.initCount).toBe(1);
      return rendered.root;
    };

    const dispatch = (payload: Record<string, unknown>) => {
      const res = handle.dispatchEvent(payload);
      expect(res.ok).toBe(true);
      return res;
    };

    const lowerScene = (root: SwiftUISceneNode) =>
      lowerSwiftUIScene({ sdk: 'OpenPeachSwiftUI', app: 'Todo11FixtureApp', root }, { width: 390, height: 844 });

    // 1. Initial render check
    let scene = renderScene();
    let texts = collectTexts(scene);
    expect(texts).toContain('StateCount:0');
    expect(texts).toContain('ModelScore:10');
    expect(texts).toContain('ModelStatus:Initial');
    expect(texts).toContain('LocalClicks:0');
    expect(texts).toContain('PathCount:0');
    expect(texts).toContain('AlertConfirmed:no');

    // Verify ZStack emission + lowering + overlapping layout coordinates
    const zStacks = findSwiftNodes(scene, (n) => n.type === 'ZStack');
    expect(zStacks.length).toBe(1);
    expect(zStacks[0].style?.alignment).toBe('bottomTrailing');
    expect(zStacks[0].children?.length).toBe(2);

    const loweredInitial = lowerScene(scene);
    const loweredZStack = findSceneNodes(loweredInitial, (n) => n.testID === 'swiftui-zstack')[0];
    expect(loweredZStack).toBeDefined();
    expect(loweredZStack.children?.length).toBe(2);
    expect(loweredZStack.children?.[0].style?.position).toBe('absolute');
    expect(loweredZStack.children?.[0].style?.zIndex).toBe(0);
    expect(loweredZStack.children?.[1].style?.position).toBe('absolute');
    expect(loweredZStack.children?.[1].style?.zIndex).toBe(1);
    expect(loweredZStack.children?.[1].style?.justifyContent).toBe('flex-end');
    expect(loweredZStack.children?.[1].style?.alignItems).toBe('flex-end');

    const laidOut = computeLayout(loweredZStack, { x: 0, y: 0, width: 390, height: 844 });
    expect(laidOut.children.length).toBe(2);
    // Both ZStack layers share the same overlapping box origin (0, 0) inside the ZStack
    expect(laidOut.children[0].modelRect.x).toBe(laidOut.children[1].modelRect.x);
    expect(laidOut.children[0].modelRect.y).toBe(laidOut.children[1].modelRect.y);

    // 2. Persistent @State across multiple op_app_dispatch_event + op_app_render cycles
    const incStateId = findActionIdByButtonLabel(scene, 'IncState');
    dispatch({ type: 'tap', actionId: incStateId });
    scene = renderScene();
    expect(collectTexts(scene)).toContain('StateCount:1');

    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'IncState') });
    scene = renderScene();
    expect(collectTexts(scene)).toContain('StateCount:2');

    // 3. Persistent @Observable + @Bindable mutations
    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'BoostModel') });
    scene = renderScene();
    texts = collectTexts(scene);
    expect(texts).toContain('ModelScore:15');
    expect(texts).toContain('ModelStatus:Updated');
    expect(texts).toContain('StateCount:2');

    // 4. Structural identity with explicit .id(...) resets child @State when ID changes
    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'IncLocal') });
    scene = renderScene();
    expect(collectTexts(scene)).toContain('LocalClicks:1');

    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'ResetChildID') });
    scene = renderScene();
    expect(collectTexts(scene)).toContain('LocalClicks:0');
    // Parent @State must remain intact
    expect(collectTexts(scene)).toContain('StateCount:2');

    // 5. NavigationPath + NavigationLink(value: 42) + .navigationDestination(for: Int.self)
    const goTo42Id = findNavLinkActionIdByLabel(scene, 'GoTo42');
    dispatch({ type: 'tap', actionId: goTo42Id });
    scene = renderScene();
    texts = collectTexts(scene);
    expect(texts).toContain('IntDestination:42');
    expect(texts).toContain('DestPathCount:1');

    // 6. FAILURE PATH 1: navigationPath.removeLast(5) when count == 1 clamps safely to root without fatal trap
    const clampId = findActionIdByButtonLabel(scene, 'ClampRemoveLast5');
    dispatch({ type: 'tap', actionId: clampId });
    scene = renderScene();
    texts = collectTexts(scene);
    expect(texts).toContain('StateCount:2');
    expect(texts).toContain('PathCount:0');

    // 7. FAILURE PATH 2: Pushing a type with no registered navigationDestination(for:) renders graceful fallback view without trap
    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'PushUnregistered') });
    scene = renderScene();
    const fallbackNodes = findSwiftNodes(scene, (n) => n.meta?.unregisteredDestination === true);
    expect(fallbackNodes.length).toBeGreaterThan(0);
    expect(collectTexts(scene).some((t) => t.includes('No navigationDestination registered for Double'))).toBe(true);

    // Pop back from unregistered fallback view via nav_back
    dispatch({ type: 'nav_back' });
    scene = renderScene();
    expect(collectTexts(scene)).toContain('PathCount:0');

    // 8. Unified .sheet(item:) open, lowering, and dismiss
    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'OpenSheetItem') });
    scene = renderScene();
    const sheetMetaNodes = findSwiftNodes(scene, (n) => Boolean(n.meta?.sheet));
    expect(sheetMetaNodes.length).toBe(1);
    const sheetMeta = sheetMetaNodes[0].meta!.sheet as Record<string, unknown>;
    expect(sheetMeta.isPresented).toBe(true);
    expect(sheetMeta.presentationStyle).toBe('sheet');
    expect(sheetMeta.itemId).toBe('payload-1');
    expect(sheetMeta.dismissActionId).toBe('sheet:dismiss');

    const loweredWithSheet = lowerScene(scene);
    const sheetOverlay = findSceneNodes(loweredWithSheet, (n) => n.testID === 'ios-sheet-card');
    expect(sheetOverlay.length).toBe(1);
    expect(findSceneNodes(sheetOverlay[0], (n) => n.text === 'SheetItemTitle:Details').length).toBe(1);

    dispatch({ type: 'dismiss_sheet' });
    scene = renderScene();
    expect(findSwiftNodes(scene, (n) => Boolean(n.meta?.sheet)).length).toBe(0);

    // 9. Unified .fullScreenCover open, lowering, and dismiss
    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'OpenFullScreen') });
    scene = renderScene();
    const fullScreenMetaNode = findSwiftNodes(scene, (n) => Boolean(n.meta?.sheet))[0];
    expect(fullScreenMetaNode).toBeDefined();
    expect((fullScreenMetaNode.meta!.sheet as Record<string, unknown>).presentationStyle).toBe('fullScreenCover');

    const loweredFullScreen = lowerScene(scene);
    const fullScreenOverlay = findSceneNodes(loweredFullScreen, (n) => n.testID === 'ios-fullscreen-cover-overlay');
    expect(fullScreenOverlay.length).toBe(1);

    dispatch({ type: 'dismiss_full_screen_cover' });
    scene = renderScene();
    expect(findSwiftNodes(scene, (n) => Boolean(n.meta?.sheet)).length).toBe(0);

    // 10. Unified .alert(title, isPresented:actions:message:) renders, runs action, and auto-dismisses
    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'OpenAlert') });
    scene = renderScene();
    const alertMetaNode = findSwiftNodes(scene, (n) => Boolean(n.meta?.alert))[0];
    expect(alertMetaNode).toBeDefined();
    const alertMeta = alertMetaNode.meta!.alert as {
      isPresented: boolean;
      presentationStyle: string;
      title: string;
      message: string;
      dismissActionId: string;
      buttons: Array<{ text: string; style: string; actionId: string }>;
    };
    expect(alertMeta.isPresented).toBe(true);
    expect(alertMeta.presentationStyle).toBe('alert');
    expect(alertMeta.title).toBe('Confirm Delete');
    expect(alertMeta.message).toBe('This action cannot be undone.');
    expect(alertMeta.buttons.length).toBe(2);
    expect(alertMeta.buttons[0].text).toBe('Confirm');
    expect(alertMeta.buttons[0].style).toBe('destructive');
    expect(alertMeta.buttons[1].text).toBe('Cancel');
    expect(alertMeta.buttons[1].style).toBe('cancel');

    const loweredAlert = lowerScene(scene);
    expect(findSceneNodes(loweredAlert, (n) => n.testID === 'ios-alert-overlay').length).toBe(1);

    // Tapping the alert Confirm button invokes its action AND dismisses the alert
    dispatch({ type: 'tap', actionId: alertMeta.buttons[0].actionId });
    scene = renderScene();
    expect(collectTexts(scene)).toContain('AlertConfirmed:yes');
    expect(findSwiftNodes(scene, (n) => Boolean(n.meta?.alert)).length).toBe(0);

    // 11. Unified .confirmationDialog open, lowering, and dismiss
    dispatch({ type: 'tap', actionId: findActionIdByButtonLabel(scene, 'OpenDialog') });
    scene = renderScene();
    const dialogMetaNode = findSwiftNodes(scene, (n) => Boolean(n.meta?.alert))[0];
    expect(dialogMetaNode).toBeDefined();
    expect((dialogMetaNode.meta!.alert as Record<string, unknown>).presentationStyle).toBe('confirmationDialog');

    const loweredDialog = lowerScene(scene);
    expect(findSceneNodes(loweredDialog, (n) => n.testID === 'ios-confirmation-dialog-overlay').length).toBe(1);

    dispatch({ type: 'dismiss_confirmation_dialog' });
    scene = renderScene();
    expect(findSwiftNodes(scene, (n) => Boolean(n.meta?.alert)).length).toBe(0);
  }, 60_000);

  test('ZStack alignment matrix and legacy sheetPresented/alertPresented fallback lowering', () => {
    const alignments: Array<{
      swift: string;
      justifyContent: NodeStyle['justifyContent'];
      alignItems: NodeStyle['alignItems'];
    }> = [
      { swift: 'topLeading', justifyContent: 'flex-start', alignItems: 'flex-start' },
      { swift: 'top', justifyContent: 'flex-start', alignItems: 'center' },
      { swift: 'topTrailing', justifyContent: 'flex-start', alignItems: 'flex-end' },
      { swift: 'leading', justifyContent: 'center', alignItems: 'flex-start' },
      { swift: 'center', justifyContent: 'center', alignItems: 'center' },
      { swift: 'trailing', justifyContent: 'center', alignItems: 'flex-end' },
      { swift: 'bottomLeading', justifyContent: 'flex-end', alignItems: 'flex-start' },
      { swift: 'bottom', justifyContent: 'flex-end', alignItems: 'center' },
      { swift: 'bottomTrailing', justifyContent: 'flex-end', alignItems: 'flex-end' },
    ];

    for (const entry of alignments) {
      const lowered = lowerSwiftUIScene(
        {
          sdk: 'OpenPeachSwiftUI',
          app: 'ZStackMatrixApp',
          root: {
            type: 'ZStack',
            meta: { alignment: entry.swift },
            children: [
              { type: 'Color', style: { backgroundColor: '#007AFF', width: 200, height: 100 } },
              { type: 'Text', text: entry.swift },
            ],
          },
        },
        { width: 390, height: 844 },
      );

      const zStack = findSceneNodes(lowered, (n) => n.testID === 'swiftui-zstack')[0];
      expect(zStack).toBeDefined();
      expect(zStack.children?.length).toBe(2);
      expect(zStack.children?.[0].style?.position).toBe('absolute');
      expect(zStack.children?.[0].style?.zIndex).toBe(0);
      expect(zStack.children?.[1].style?.position).toBe('absolute');
      expect(zStack.children?.[1].style?.zIndex).toBe(1);
      expect(zStack.children?.[1].style?.justifyContent).toBe(entry.justifyContent);
      expect(zStack.children?.[1].style?.alignItems).toBe(entry.alignItems);
    }

    // Legacy sheetPresented/sheetContent + alertPresented/alertTitle keys must remain backward compatible
    const legacyLowered = lowerSwiftUIScene(
      {
        sdk: 'OpenPeachSwiftUI',
        app: 'LegacyOverlayApp',
        root: {
          type: 'VStack',
          children: [{ type: 'Text', text: 'Base' }],
          meta: {
            sheetPresented: true,
            sheetContent: { type: 'Text', text: 'Legacy Sheet Body' },
            alertPresented: true,
            alertTitle: 'Legacy Alert Title',
          },
        },
      },
      { width: 390, height: 844 },
    );

    expect(findSceneNodes(legacyLowered, (n) => n.testID === 'ios-sheet-card').length).toBe(1);
    expect(findSceneNodes(legacyLowered, (n) => n.testID === 'ios-alert-overlay').length).toBe(1);
  });
});
