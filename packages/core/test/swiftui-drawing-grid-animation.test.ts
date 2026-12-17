import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime';
import { lowerSwiftUIScene, type SwiftUISceneNode } from '../src/swiftui-engine';
import { computeLayout, findByTestId, type LayoutNode, type SceneNodeInput } from '../src/scene';
import { renderSceneWithSkia } from '../src/skia-renderer';
import { FrameLoop } from '../src/frameloop';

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

function collectTexts(node: SwiftUISceneNode | null | undefined): string[] {
  return findSwiftNodes(node, (n) => n.type === 'Text' && typeof n.text === 'string').map((n) => n.text!);
}

function findActionIdByButtonLabel(node: SwiftUISceneNode, label: string): string {
  const buttons = findSwiftNodes(node, (n) => n.type === 'Button');
  for (const btn of buttons) {
    if (collectTexts(btn).includes(label) && typeof btn.meta?.actionId === 'string') {
      return btn.meta.actionId;
    }
  }
  throw new Error(`Button "${label}" not found`);
}

function countBluePixelsInRegion(
  rgba: Uint8Array,
  imgWidth: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  let count = 0;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.floor(y1); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.floor(x1); x++) {
      const idx = (y * imgWidth + x) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const a = rgba[idx + 3] ?? 0;
      // iOS systemBlue (#007AFF): high blue channel, low red, opaque
      if (a > 128 && b > 180 && r < 90 && b > r + 100) {
        count++;
      }
    }
  }
  return count;
}

function countNonWhitePixels(rgba: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] ?? 255;
    const g = rgba[i + 1] ?? 255;
    const b = rgba[i + 2] ?? 255;
    const a = rgba[i + 3] ?? 0;
    if (a > 32 && (r < 245 || g < 245 || b < 245)) {
      count++;
    }
  }
  return count;
}

describe('Todo 12 — SwiftUI Drawing (Canvas/Path/Shape), GeometryReader, Grid/LazyGrid, and Animations', () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) {
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('Happy + Failure Paths: real SwiftWasm GeometryReader, 3-column adaptive LazyVGrid, Grid/GridRow, trimmed Circle stroke CanvasKit quadrant pixels, Canvas vector drawing, withAnimation spring interpolation, and zero-area/empty-columns safety', async () => {
    const appDir = mkdtempSync(join(tmpdir(), 'openpeach-t12-swiftui-app-'));
    const cacheDir = mkdtempSync(join(tmpdir(), 'openpeach-t12-swiftui-cache-'));
    tempDirs.push(appDir, cacheDir);

    const sourcesDir = join(appDir, 'Sources');
    mkdirSync(sourcesDir, { recursive: true });

    writeFileSync(
      join(sourcesDir, 'Todo12FixtureApp.swift'),
      `import SwiftUI

@main
struct Todo12FixtureApp: App {
    @State private var expanded: Bool = false
    @Namespace private var heroNS

    var body: some Scene {
        WindowGroup {
            VStack {
                GeometryReader { proxy in
                    VStack {
                        Text("GeoSize:\\(Int(proxy.size.width))x\\(Int(proxy.size.height))")
                        Text("GeoLocal:\\(Int(proxy.frame(in: .local).width))")
                        Text("GeoNamed:\\(Int(proxy.frame(in: .named("board")).width))")
                        Text("GeoSafeTop:\\(Int(proxy.safeAreaInsets.top))")
                    }
                }
                .frame(width: 390, height: 120)
                .coordinateSpace(name: "board")

                LazyVGrid(columns: [GridItem(.adaptive(minimum: 100))], spacing: 8) {
                    Text("Tile0").frame(height: 40)
                    Text("Tile1").frame(height: 40)
                    Text("Tile2").frame(height: 40)
                    Text("Tile3").frame(height: 40)
                    Text("Tile4").frame(height: 40)
                    Text("Tile5").frame(height: 40)
                }
                .frame(width: 390)
                .accessibilityIdentifier("adaptive-3col-grid")

                Grid(horizontalSpacing: 8, verticalSpacing: 8) {
                    GridRow {
                        Text("SpanCell").gridCellColumns(2).frame(height: 30)
                        Text("RightCell").frame(height: 30)
                    }
                }
                .frame(width: 390)
                .accessibilityIdentifier("explicit-grid")

                Circle()
                    .trim(from: 0, to: 0.75)
                    .stroke(Color.blue, lineWidth: 8)
                    .frame(width: 120, height: 120)
                    .accessibilityIdentifier("trimmed-arc")

                Canvas { context, size in
                    var tri = Path()
                    tri.move(to: CGPoint(x: 10, y: 10))
                    tri.addLine(to: CGPoint(x: size.width - 10, y: 10))
                    tri.addQuadCurve(
                        to: CGPoint(x: size.width / 2, y: size.height - 10),
                        control: CGPoint(x: size.width - 10, y: size.height / 2)
                    )
                    tri.closeSubpath()
                    context.fill(tri, with: .color(.green))

                    var arcPath = Path()
                    arcPath.addArc(
                        center: CGPoint(x: size.width / 2, y: size.height / 2),
                        radius: 28,
                        startAngle: .degrees(0),
                        endAngle: .degrees(180),
                        clockwise: false
                    )
                    context.stroke(arcPath, with: .color(.red), style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    context.draw(Text("CanvasOK"), at: CGPoint(x: size.width / 2, y: 24))
                }
                .frame(width: 140, height: 100)
                .accessibilityIdentifier("custom-canvas")

                // Animated hero badge controlled by withAnimation(.spring())
                VStack {
                    Text(expanded ? "Expanded" : "Compact")
                }
                .frame(width: 120, height: 48)
                .opacity(expanded ? 1.0 : 0.35)
                .scaleEffect(expanded ? 1.25 : 0.8)
                .offset(x: expanded ? 40 : 0, y: 0)
                .transition(.opacity.combined(with: .scale))
                .matchedGeometryEffect(id: "hero-badge", in: heroNS)
                .accessibilityIdentifier("animated-hero")

                Button("ToggleExpand") {
                    withAnimation(.spring()) {
                        expanded.toggle()
                    }
                }

                // FAILURE PATH fixtures: zero-area Path & empty-columns LazyVGrid
                VStack {
                    Path(CGRect.zero)
                        .stroke(Color.blue, lineWidth: 4)
                        .frame(width: 0, height: 0)
                        .accessibilityIdentifier("zero-area-path")

                    LazyVGrid(columns: []) {
                        Text("Fallback0").frame(height: 30)
                        Text("Fallback1").frame(height: 30)
                    }
                    .frame(width: 390)
                    .accessibilityIdentifier("empty-cols-grid")
                }
            }
        }
    }
}
`,
    );

    const built = buildSwiftWasmProject(appDir, { cacheRoot: cacheDir });
    expect(existsSync(built.wasmPath)).toBe(true);
    const wasmBytes = new Uint8Array(readFileSync(built.wasmPath));

    const handle = await instantiateSwiftWasmApp({ wasmBytes, files: {} });
    expect(handle.hasGenericCAbi()).toBe(true);
    expect(handle.init()).toBe(0);

    const renderPayload = () => {
      const res = handle.render(390, 844, 2) as {
        sdk: string;
        app: string;
        root: SwiftUISceneNode;
        runtime?: { activeAnimation?: Record<string, unknown> };
      };
      expect(res.root).toBeDefined();
      return res;
    };

    const initialPayload = renderPayload();
    const initialTexts = collectTexts(initialPayload.root);

    // 1. Verify GeometryReader 2-pass proposed-size evaluation
    expect(initialTexts).toContain('GeoSize:390x120');
    expect(initialTexts).toContain('GeoLocal:390');
    expect(initialTexts).toContain('GeoNamed:390');
    expect(initialTexts).toContain('GeoSafeTop:62');

    // Lower full scene and compute layout on 390x844 viewport
    const loweredInitial = lowerSwiftUIScene(initialPayload, { width: 390, height: 844 });
    const laidOutInitial = computeLayout(loweredInitial, { x: 0, y: 0, width: 390, height: 844 });

    // 2. Verify 3-column adaptive LazyVGrid on 390pt width
    const adaptiveGrid = findByTestId(laidOutInitial, 'adaptive-3col-grid');
    expect(adaptiveGrid).not.toBeNull();
    expect(adaptiveGrid!.children.length).toBe(6);
    const colXs = adaptiveGrid!.children.slice(0, 3).map((c) => Math.round(c.modelRect.x));
    const uniqueColXs = new Set(colXs);
    expect(uniqueColXs.size).toBe(3);
    // Row 0 tiles (0, 1, 2) share the same y; Row 1 tiles (3, 4, 5) sit strictly below Row 0
    expect(adaptiveGrid!.children[0]!.modelRect.y).toBe(adaptiveGrid!.children[1]!.modelRect.y);
    expect(adaptiveGrid!.children[1]!.modelRect.y).toBe(adaptiveGrid!.children[2]!.modelRect.y);
    expect(adaptiveGrid!.children[3]!.modelRect.y).toBeGreaterThan(adaptiveGrid!.children[0]!.modelRect.y);
    // Row 1 tile 0 aligns vertically with Row 0 tile 0
    expect(Math.round(adaptiveGrid!.children[3]!.modelRect.x)).toBe(Math.round(adaptiveGrid!.children[0]!.modelRect.x));
    for (const child of adaptiveGrid!.children) {
      expect(Number.isFinite(child.modelRect.x)).toBe(true);
      expect(Number.isFinite(child.modelRect.y)).toBe(true);
      expect(child.modelRect.width).toBeGreaterThan(95);
    }

    // Verify explicit Grid + GridRow + gridCellColumns(2)
    const explicitGrid = findByTestId(laidOutInitial, 'explicit-grid');
    expect(explicitGrid).not.toBeNull();
    expect(explicitGrid!.children.length).toBe(2);
    expect(explicitGrid!.children[0]!.modelRect.width).toBeGreaterThan(explicitGrid!.children[1]!.modelRect.width * 1.5);

    // 3. Verify Circle().trim(from: 0, to: 0.75).stroke(.blue, lineWidth: 8) via CanvasKit RGBA pixels
    const trimmedArcNode = findByTestId(laidOutInitial, 'trimmed-arc');
    expect(trimmedArcNode).not.toBeNull();
    expect(trimmedArcNode!.vectorDrawList?.ops.length).toBe(1);
    const arcOp = trimmedArcNode!.vectorDrawList!.ops[0] as { trimStart?: number; trimEnd?: number };
    expect(arcOp.trimStart).toBe(0);
    expect(arcOp.trimEnd).toBe(0.75);

    const isolatedArcScene: SceneNodeInput = {
      type: 'View',
      style: { width: 120, height: 120, backgroundColor: '#FFFFFF' },
      children: [
        {
          type: 'View',
          testID: 'arc-render',
          vectorDrawList: trimmedArcNode!.vectorDrawList,
          style: { width: 120, height: 120 },
        },
      ],
    };
    const arcLayout = computeLayout(isolatedArcScene, { x: 0, y: 0, width: 120, height: 120 });
    const arcRendered = await renderSceneWithSkia(arcLayout, { width: 120, height: 120, scale: 1 });
    expect(arcRendered.width).toBe(120);
    expect(arcRendered.height).toBe(120);

    // Inspect the 4 quadrants (inset away from center axes by 10px to avoid stroke bleed at 0/90/180/270 deg)
    const bottomRightBlue = countBluePixelsInRegion(arcRendered.rgba, 120, 70, 70, 120, 120);
    const bottomLeftBlue = countBluePixelsInRegion(arcRendered.rgba, 120, 0, 70, 50, 120);
    const topLeftBlue = countBluePixelsInRegion(arcRendered.rgba, 120, 0, 0, 50, 50);
    const topRightBlue = countBluePixelsInRegion(arcRendered.rgba, 120, 70, 0, 120, 50);

    expect(bottomRightBlue).toBeGreaterThan(50);
    expect(bottomLeftBlue).toBeGreaterThan(50);
    expect(topLeftBlue).toBeGreaterThan(50);
    expect(topRightBlue).toBe(0);

    // 4. Verify custom Canvas vector drawing renders non-zero pixels in CanvasKit
    const customCanvasNode = findByTestId(laidOutInitial, 'custom-canvas');
    expect(customCanvasNode).not.toBeNull();
    expect(customCanvasNode!.vectorDrawList?.ops.length).toBeGreaterThanOrEqual(3);

    const isolatedCanvasScene: SceneNodeInput = {
      type: 'View',
      style: { width: 140, height: 100, backgroundColor: '#FFFFFF' },
      children: [
        {
          type: 'View',
          vectorDrawList: customCanvasNode!.vectorDrawList,
          style: { width: 140, height: 100 },
        },
      ],
    };
    const canvasLayout = computeLayout(isolatedCanvasScene, { x: 0, y: 0, width: 140, height: 100 });
    const canvasRendered = await renderSceneWithSkia(canvasLayout, { width: 140, height: 100, scale: 1 });
    expect(countNonWhitePixels(canvasRendered.rgba)).toBeGreaterThan(400);

    // 5. Verify withAnimation(.spring()) + .transition + .matchedGeometryEffect -> FrameLoop interpolation
    const initialHero = findByTestId(laidOutInitial, 'animated-hero');
    expect(initialHero).not.toBeNull();
    expect(initialHero!.props?.transition).toBeDefined();
    expect((initialHero!.props?.matchedGeometry as Record<string, unknown>)?.id).toBe('hero-badge');

    let currentTree = loweredInitial;
    const loop = new FrameLoop({
      renderRoot: () => currentTree,
      profile: 'iphone-17-pro',
      deterministic: true,
    });
    const frame0 = loop.step(16);
    const heroFrame0 = findByTestId(frame0.scene, 'animated-hero')!;
    expect(heroFrame0.presentationTransform.scale).toBeCloseTo(0.8, 2);
    expect(heroFrame0.presentationTransform.opacity).toBeCloseTo(0.35, 2);

    // Tap ToggleExpand -> triggers withAnimation(.spring()) { expanded.toggle() }
    const toggleId = findActionIdByButtonLabel(initialPayload.root, 'ToggleExpand');
    const tapRes = handle.dispatchEvent({ type: 'tap', actionId: toggleId });
    if (!tapRes.ok) throw new Error(`ToggleExpand dispatch failed: ${tapRes.error}`);

    const afterPayload = tapRes.scene;
    expect(collectTexts(afterPayload.root)).toContain('Expanded');
    expect(afterPayload.runtime?.activeAnimation?.kind).toBe('spring');

    const loweredAfter = lowerSwiftUIScene(afterPayload, { width: 390, height: 844 });
    currentTree = loweredAfter;

    // Step 2 frames (32ms) -> spring should be strictly between initial (0.8 / 0.35) and target (1.25 / 1.0)
    loop.step(16);
    const midFrame = loop.step(16);
    const heroMid = findByTestId(midFrame.scene, 'animated-hero')!;
    expect(heroMid.presentationTransform.scale).toBeGreaterThan(0.8);
    expect(heroMid.presentationTransform.scale).toBeLessThan(1.25);
    expect(heroMid.presentationTransform.opacity).toBeGreaterThan(0.35);
    expect(heroMid.presentationTransform.opacity).toBeLessThan(1.0);
    expect(heroMid.presentationTransform.translateX).toBeGreaterThan(0);
    expect(heroMid.presentationTransform.translateX).toBeLessThan(40);

    // Step enough frames to settle near target
    let settledFrame = midFrame;
    for (let i = 0; i < 60; i++) {
      settledFrame = loop.step(16);
    }
    const heroSettled = findByTestId(settledFrame.scene, 'animated-hero')!;
    expect(heroSettled.presentationTransform.scale).toBeCloseTo(1.25, 1);
    expect(heroSettled.presentationTransform.opacity).toBeCloseTo(1.0, 1);
    expect(heroSettled.presentationTransform.translateX).toBeCloseTo(40, 0);

    // 6. FAILURE PATH 1: Path(CGRect.zero) produces clean no-op draw list without crash or NaN
    const zeroPathNode = findByTestId(laidOutInitial, 'zero-area-path');
    expect(zeroPathNode).not.toBeNull();
    expect(zeroPathNode!.vectorDrawList?.ops.length ?? 0).toBe(0);
    expect(Number.isFinite(zeroPathNode!.modelRect.width)).toBe(true);
    expect(Number.isFinite(zeroPathNode!.modelRect.height)).toBe(true);

    const zeroScene: SceneNodeInput = {
      type: 'View',
      style: { width: 64, height: 64, backgroundColor: '#FFFFFF' },
      children: [
        {
          type: 'View',
          vectorDrawList: zeroPathNode!.vectorDrawList,
          style: { width: 0, height: 0 },
        },
      ],
    };
    const zeroLayout = computeLayout(zeroScene, { x: 0, y: 0, width: 64, height: 64 });
    const zeroRendered = await renderSceneWithSkia(zeroLayout, { width: 64, height: 64, scale: 1 });
    expect(countNonWhitePixels(zeroRendered.rgba)).toBe(0);

    // 7. FAILURE PATH 2: LazyVGrid(columns: []) falls back cleanly to single column with zero NaN
    const emptyColsGrid = findByTestId(laidOutInitial, 'empty-cols-grid');
    expect(emptyColsGrid).not.toBeNull();
    expect(emptyColsGrid!.children.length).toBe(2);
    expect(emptyColsGrid!.children[0]!.modelRect.x).toBe(emptyColsGrid!.children[1]!.modelRect.x);
    expect(emptyColsGrid!.children[1]!.modelRect.y).toBeGreaterThan(emptyColsGrid!.children[0]!.modelRect.y);
    for (const c of emptyColsGrid!.children) {
      expect(Number.isFinite(c.modelRect.x)).toBe(true);
      expect(Number.isFinite(c.modelRect.y)).toBe(true);
      expect(Number.isFinite(c.modelRect.width)).toBe(true);
      expect(Number.isFinite(c.modelRect.height)).toBe(true);
      expect(c.modelRect.width).toBeGreaterThan(0);
    }
  }, 60_000);
});
