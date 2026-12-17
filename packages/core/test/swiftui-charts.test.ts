/**
 * Todo 15 — [C3] Charts Framework (`Chart`, `BarMark`, `LineMark`, `AreaMark`,
 * `PointMark`, `RuleMark`, `SectorMark` -> `VectorDrawList`)
 *
 * Verifies:
 * 1. Automatic SwiftWasm SDK target discovery of `swift/OpenPeachSwiftUI/Charts/`
 *    without modifying `swiftwasm-builder.ts`.
 * 2. Happy path QA: Multi-series `BarMark` + `LineMark` chart, `AreaMark` +
 *    `PointMark` + `RuleMark` chart, and `SectorMark` donut chart compiled from
 *    real Swift via SwiftWasm, lowered to `VectorDrawList` IR + SceneTree axis/legend
 *    labels, and rendered through CanvasKit/Skia with verified pixel colors,
 *    proportional bar heights, and donut center hole.
 * 3. Failure path QA: `Chart` with empty data array `[]`, single zero-value datum,
 *    and zero-sum `SectorMark` render empty-state axes/ring cleanly with zero NaN
 *    or Infinity coordinates and zero crash.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { lowerSwiftUIScene, type SwiftUISceneNode } from '../src/swiftui-engine.ts';
import {
  computeLayout,
  findByTestId,
  type LayoutNode,
  type SceneNodeInput,
  type VectorDrawList,
  type VectorRectOp,
} from '../src/scene.ts';
import { renderSceneWithSkia } from '../src/skia-renderer.ts';

function collectLayoutNodes(node: LayoutNode, pred: (n: LayoutNode) => boolean, acc: LayoutNode[] = []): LayoutNode[] {
  if (pred(node)) acc.push(node);
  for (const child of node.children) {
    collectLayoutNodes(child, pred, acc);
  }
  return acc;
}

function collectTextsFromLayout(node: LayoutNode): string[] {
  return collectLayoutNodes(node, (n) => n.type === 'Text' && typeof n.text === 'string').map((n) => n.text!);
}

function assertNoNaNInVectorDrawList(vdl: VectorDrawList | undefined): void {
  const viewBox = vdl?.viewBox;
  expect(viewBox).toBeDefined();
  expect(Number.isFinite(viewBox?.width)).toBe(true);
  expect(Number.isFinite(viewBox?.height)).toBe(true);
  const serialized = JSON.stringify(vdl);
  expect(serialized).not.toContain('NaN');
  expect(serialized).not.toContain('Infinity');
  expect(serialized).not.toContain('null');
}

function countMatchingPixelsInRegion(
  rgba: Uint8Array,
  imgWidth: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  predicate: (r: number, g: number, b: number, a: number) => boolean
): number {
  let count = 0;
  const maxY = Math.min(Math.floor(rgba.length / 4 / imgWidth), Math.floor(y1));
  const maxX = Math.min(imgWidth, Math.floor(x1));
  for (let y = Math.max(0, Math.floor(y0)); y < maxY; y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < maxX; x++) {
      const idx = (y * imgWidth + x) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const a = rgba[idx + 3] ?? 0;
      if (predicate(r, g, b, a)) count++;
    }
  }
  return count;
}

async function renderChartContainerToRgba(
  chartNode: SceneNodeInput,
  width = 360,
  height = 240
): Promise<{ layout: LayoutNode; rgba: Uint8Array; pngBytes: Uint8Array }> {
  const root: SceneNodeInput = {
    type: 'View',
    testID: 'chart-test-host',
    style: { width, height, backgroundColor: '#FFFFFF' },
    children: [chartNode],
  };
  const layout = computeLayout(root, { x: 0, y: 0, width, height });
  const rendered = await renderSceneWithSkia(layout, { width, height, scale: 1 });
  return { layout, rgba: rendered.rgba, pngBytes: rendered.png };
}

describe('Todo 15 — SwiftUI Charts Framework (BarMark, LineMark, AreaMark, PointMark, RuleMark, SectorMark -> VectorDrawList)', () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) {
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('Happy + Failure Paths: compiles Swift Charts fixture via SwiftWasm, lowers all 5 mark types + empty/zero states to VectorDrawList, and verifies CanvasKit RGBA pixels', async () => {
    const appDir = mkdtempSync(join(tmpdir(), 'openpeach-t15-charts-app-'));
    const cacheDir = mkdtempSync(join(tmpdir(), 'openpeach-t15-charts-cache-'));
    tempDirs.push(appDir, cacheDir);

    const sourcesDir = join(appDir, 'Sources');
    mkdirSync(sourcesDir, { recursive: true });

    writeFileSync(
      join(sourcesDir, 'ChartsFixtureApp.swift'),
      `import SwiftUI
import Charts

struct QuarterPoint: Identifiable {
    let id: String
    let quarter: String
    let value: Double
    let series: String
}

struct SliceItem: Identifiable {
    let id: String
    let category: String
    let amount: Double
}

@main
struct ChartsFixtureApp: App {
    let salesBars: [QuarterPoint] = [
        QuarterPoint(id: "b1", quarter: "Q1", value: 25, series: "Actual"),
        QuarterPoint(id: "b2", quarter: "Q2", value: 50, series: "Actual"),
        QuarterPoint(id: "b3", quarter: "Q3", value: 100, series: "Actual"),
        QuarterPoint(id: "b4", quarter: "Q4", value: 75, series: "Actual")
    ]

    let targetLine: [QuarterPoint] = [
        QuarterPoint(id: "l1", quarter: "Q1", value: 40, series: "Target"),
        QuarterPoint(id: "l2", quarter: "Q2", value: 60, series: "Target"),
        QuarterPoint(id: "l3", quarter: "Q3", value: 80, series: "Target"),
        QuarterPoint(id: "l4", quarter: "Q4", value: 90, series: "Target")
    ]

    let areaPoints: [QuarterPoint] = [
        QuarterPoint(id: "a1", quarter: "Mon", value: 20, series: "Load"),
        QuarterPoint(id: "a2", quarter: "Tue", value: 65, series: "Load"),
        QuarterPoint(id: "a3", quarter: "Wed", value: 45, series: "Load"),
        QuarterPoint(id: "a4", quarter: "Thu", value: 85, series: "Load")
    ]

    let donutSlices: [SliceItem] = [
        SliceItem(id: "s1", category: "Swift", amount: 50),
        SliceItem(id: "s2", category: "TypeScript", amount: 30),
        SliceItem(id: "s3", category: "Rust", amount: 20)
    ]

    let emptyData: [QuarterPoint] = []
    let zeroData: [QuarterPoint] = [
        QuarterPoint(id: "z1", quarter: "Zero", value: 0, series: "Flat")
    ]

    var body: some Scene {
        WindowGroup {
            VStack {
                // 1. Multi-series BarMark + LineMark
                Chart {
                    ForEach(salesBars) { item in
                        BarMark(
                            x: .value("Quarter", item.quarter),
                            y: .value("Revenue", item.value)
                        )
                        .foregroundStyle(by: .value("Series", item.series))
                        .cornerRadius(4)
                    }
                    ForEach(targetLine) { item in
                        LineMark(
                            x: .value("Quarter", item.quarter),
                            y: .value("Revenue", item.value)
                        )
                        .foregroundStyle(by: .value("Series", item.series))
                        .interpolationMethod(.linear)
                    }
                }
                .chartForegroundStyleScale([
                    "Actual": Color.blue,
                    "Target": Color.red
                ])
                .chartXAxis(.visible)
                .chartYAxis(.visible)
                .chartLegend(.visible)
                .frame(width: 360, height: 220)
                .accessibilityIdentifier("bar-line-chart")

                // 2. AreaMark + PointMark + RuleMark
                Chart {
                    ForEach(areaPoints) { item in
                        AreaMark(
                            x: .value("Day", item.quarter),
                            y: .value("Load", item.value)
                        )
                        .foregroundStyle(Color.green)
                        .interpolationMethod(.catmullRom)

                        PointMark(
                            x: .value("Day", item.quarter),
                            y: .value("Load", item.value)
                        )
                        .foregroundStyle(Color.red)
                        .symbolSize(80)
                    }
                    RuleMark(y: .value("Threshold", 50))
                        .foregroundStyle(Color.blue)
                }
                .frame(width: 360, height: 220)
                .accessibilityIdentifier("area-point-rule-chart")

                // 3. SectorMark Donut Chart
                Chart(donutSlices) { slice in
                    SectorMark(
                        angle: .value("Amount", slice.amount),
                        innerRadius: .ratio(0.55),
                        angularInset: 2
                    )
                    .foregroundStyle(by: .value("Category", slice.category))
                }
                .chartForegroundStyleScale([
                    "Swift": Color.blue,
                    "TypeScript": Color.green,
                    "Rust": Color.red
                ])
                .chartLegend(.visible)
                .frame(width: 240, height: 240)
                .accessibilityIdentifier("sector-donut-chart")

                // 4. Failure path: Empty data array []
                Chart(emptyData) { item in
                    BarMark(
                        x: .value("Quarter", item.quarter),
                        y: .value("Revenue", item.value)
                    )
                }
                .frame(width: 320, height: 180)
                .accessibilityIdentifier("empty-chart")

                // 5. Failure path: Single zero-value datum
                Chart(zeroData) { item in
                    BarMark(
                        x: .value("Quarter", item.quarter),
                        y: .value("Revenue", item.value)
                    )
                    .foregroundStyle(Color.blue)
                }
                .frame(width: 320, height: 180)
                .accessibilityIdentifier("zero-datum-chart")
            }
        }
    }
}
`
    );

    // 1. Compile SwiftWasm project — verify Charts target was auto-discovered
    const buildResult = buildSwiftWasmProject(appDir, {
      cacheRoot: cacheDir,
    });
    expect(buildResult.discoveredSdkTargets).toContain('Charts');
    expect(existsSync(buildResult.wasmPath)).toBe(true);

    // 2. Instantiate compiled SwiftWasm app and extract SceneTree
    const wasmBytes = new Uint8Array(readFileSync(buildResult.wasmPath));
    const runtime = await instantiateSwiftWasmApp({ wasmBytes, files: {} });
    expect(runtime.hasGenericCAbi()).toBe(true);
    expect(runtime.init()).toBe(0);
    const payload = runtime.render(390, 1200, 1) as {
      sdk: string;
      app: string;
      root: SwiftUISceneNode;
    };
    expect(payload.root).toBeDefined();

    // 3. Lower entire SwiftUI tree to OpenPeach SceneNodeInput
    const lowered = lowerSwiftUIScene(payload, { width: 390, height: 1200 });
    const fullLayout = computeLayout(lowered, { x: 0, y: 0, width: 390, height: 1200 });

    // --- Chart 1: Multi-series BarMark + LineMark ---
    const barLineNode = findByTestId(fullLayout, 'bar-line-chart');
    expect(barLineNode).not.toBeNull();
    const barLineCanvas = findByTestId(barLineNode!, 'swiftui-chart-canvas');
    expect(barLineCanvas).not.toBeNull();
    const barLineVdl = barLineCanvas!.props?.vectorDrawList as VectorDrawList | undefined;
    assertNoNaNInVectorDrawList(barLineVdl);

    // Verify 4 proportional bars (Q1=25, Q2=50, Q3=100, Q4=75)
    const barOps = barLineVdl!.ops.filter((op): op is VectorRectOp => op.type === 'rect');
    expect(barOps.length).toBe(4);
    expect(barOps[1]!.height).toBeCloseTo(barOps[0]!.height * 2, 1);
    expect(barOps[2]!.height).toBeCloseTo(barOps[0]!.height * 4, 1);
    expect(barOps[3]!.height).toBeCloseTo(barOps[0]!.height * 3, 1);

    // Verify LineMark path op present with distinct red series color
    const lineOps = barLineVdl!.ops.filter((op) => op.type === 'path');
    expect(lineOps.length).toBe(1);
    expect(lineOps[0]!.paint?.stroke).toBe('#FF3B30');

    // Verify axis labels & legend texts
    const barLineTexts = collectTextsFromLayout(barLineNode!);
    expect(barLineTexts).toContain('Q1');
    expect(barLineTexts).toContain('Q2');
    expect(barLineTexts).toContain('Q3');
    expect(barLineTexts).toContain('Q4');
    expect(barLineTexts).toContain('Actual');
    expect(barLineTexts).toContain('Target');

    // Render Bar+Line chart via CanvasKit and verify blue (bars) + red (line) pixels
    const barLineInput = lowered.children![0]!.children
      ? findSceneInputByTestId(lowered, 'bar-line-chart')!
      : lowered;
    const barLineRender = await renderChartContainerToRgba(barLineInput, 360, 220);
    expect(barLineRender.pngBytes.length).toBeGreaterThan(500);
    const blueBarPixels = countMatchingPixelsInRegion(
      barLineRender.rgba,
      360,
      44,
      14,
      344,
      170,
      (r, g, b, a) => a > 128 && b > 180 && r < 90
    );
    const redLinePixels = countMatchingPixelsInRegion(
      barLineRender.rgba,
      360,
      44,
      14,
      344,
      170,
      (r, g, b, a) => a > 128 && r > 180 && b < 100
    );
    expect(blueBarPixels).toBeGreaterThan(200);
    expect(redLinePixels).toBeGreaterThan(40);

    // --- Chart 2: AreaMark + PointMark + RuleMark ---
    const areaNode = findByTestId(fullLayout, 'area-point-rule-chart');
    expect(areaNode).not.toBeNull();
    const areaCanvas = findByTestId(areaNode!, 'swiftui-chart-canvas');
    const areaVdl = areaCanvas!.props?.vectorDrawList as VectorDrawList | undefined;
    assertNoNaNInVectorDrawList(areaVdl);

    const areaPaths = areaVdl!.ops.filter((op) => op.type === 'path');
    expect(areaPaths.length).toBeGreaterThanOrEqual(2); // filled area + top stroke
    // Catmull-Rom smooth cubic bezier curves emitted
    expect((areaPaths[0] as { d: string }).d).toContain('C ');
    const pointOps = areaVdl!.ops.filter((op) => op.type === 'circle');
    expect(pointOps.length).toBe(4);

    const areaInput = findSceneInputByTestId(lowered, 'area-point-rule-chart')!;
    const areaRender = await renderChartContainerToRgba(areaInput, 360, 220);
    const greenAreaPixels = countMatchingPixelsInRegion(
      areaRender.rgba,
      360,
      44,
      14,
      344,
      180,
      (r, g, b, a) => a > 128 && g > r + 15 && g > b + 10
    );
    const redPointPixels = countMatchingPixelsInRegion(
      areaRender.rgba,
      360,
      44,
      14,
      344,
      180,
      (r, g, b, a) => a > 128 && r > 180 && g < 110
    );
    expect(greenAreaPixels).toBeGreaterThan(200);
    expect(redPointPixels).toBeGreaterThan(40);

    // --- Chart 3: SectorMark Donut Chart ---
    const donutNode = findByTestId(fullLayout, 'sector-donut-chart');
    expect(donutNode).not.toBeNull();
    const donutCanvas = findByTestId(donutNode!, 'swiftui-chart-canvas');
    const donutVdl = donutCanvas!.props?.vectorDrawList as VectorDrawList | undefined;
    assertNoNaNInVectorDrawList(donutVdl);

    const sectorPaths = donutVdl!.ops.filter((op) => op.type === 'path');
    expect(sectorPaths.length).toBe(3);
    const donutTexts = collectTextsFromLayout(donutNode!);
    expect(donutTexts).toContain('Swift');
    expect(donutTexts).toContain('TypeScript');
    expect(donutTexts).toContain('Rust');

    const donutInput = findSceneInputByTestId(lowered, 'sector-donut-chart')!;
    const donutRender = await renderChartContainerToRgba(donutInput, 240, 240);
    // Verify all 3 distinct sector colors appear in the donut ring
    const donutBlue = countMatchingPixelsInRegion(
      donutRender.rgba,
      240,
      10,
      10,
      230,
      210,
      (r, g, b, a) => a > 128 && b > 180 && r < 90
    );
    const donutGreen = countMatchingPixelsInRegion(
      donutRender.rgba,
      240,
      10,
      10,
      230,
      210,
      (r, g, b, a) => a > 128 && g > 150 && r < 100 && b < 130
    );
    const donutRed = countMatchingPixelsInRegion(
      donutRender.rgba,
      240,
      10,
      10,
      230,
      210,
      (r, g, b, a) => a > 128 && r > 180 && g < 100 && b < 100
    );
    expect(donutBlue).toBeGreaterThan(300);
    expect(donutGreen).toBeGreaterThan(200);
    expect(donutRed).toBeGreaterThan(100);
    // Proportional area check: 50% Swift (blue) > 30% TypeScript (green) > 20% Rust (red)
    expect(donutBlue).toBeGreaterThan(donutGreen);
    expect(donutGreen).toBeGreaterThan(donutRed);

    // Donut center hole (cx=120, cy=108) must remain white background
    const centerHoleNonWhite = countMatchingPixelsInRegion(
      donutRender.rgba,
      240,
      108,
      96,
      132,
      120,
      (r, g, b, a) => a > 128 && (r < 240 || g < 240 || b < 240)
    );
    expect(centerHoleNonWhite).toBe(0);

    // --- Chart 4 & 5: Failure Path QA (Empty array [] & Single zero-value datum) ---
    for (const testId of ['empty-chart', 'zero-datum-chart']) {
      const node = findByTestId(fullLayout, testId);
      expect(node).not.toBeNull();
      const canvas = findByTestId(node!, 'swiftui-chart-canvas');
      expect(canvas).not.toBeNull();
      const vdl = canvas!.props?.vectorDrawList as VectorDrawList | undefined;
      assertNoNaNInVectorDrawList(vdl);
      // Must still draw clean empty-state gridlines/axes
      const gridLines = vdl!.ops.filter((op) => op.type === 'line');
      expect(gridLines.length).toBeGreaterThanOrEqual(2);

      const input = findSceneInputByTestId(lowered, testId)!;
      const rendered = await renderChartContainerToRgba(input, 320, 180);
      expect(rendered.pngBytes.length).toBeGreaterThan(100);
    }
  }, 60000);

  test('Unit: empty/zero-sum SectorMark and hidden axes/legend modifiers lower cleanly without NaN', async () => {
    const swiftTree: SwiftUISceneNode = {
      type: 'VStack',
      children: [
        {
          type: 'Chart',
          style: { width: 200, height: 200 },
          meta: {
            accessibilityIdentifier: 'zero-sector',
            chartSpec: {
              marks: [
                {
                  kind: 'sector',
                  angle: { label: 'A', kind: 'number', numericValue: 0, stringValue: '0' },
                  innerRadius: { kind: 'ratio', value: 0.5 },
                },
              ],
              legendVisibility: 'hidden',
            },
          },
        },
        {
          type: 'Chart',
          style: { width: 300, height: 180 },
          meta: {
            accessibilityIdentifier: 'hidden-axes-chart',
            chartSpec: {
              marks: [
                {
                  kind: 'bar',
                  x: { label: 'X', kind: 'string', stringValue: 'A' },
                  y: { label: 'Y', kind: 'number', numericValue: 42, stringValue: '42' },
                },
              ],
              xAxisVisibility: 'hidden',
              yAxisVisibility: 'hidden',
              legendVisibility: 'hidden',
            },
          },
        },
      ],
    };

    const lowered = lowerSwiftUIScene(
      { sdk: 'swiftui', app: 'ChartsUnitTest', root: swiftTree },
      { width: 340, height: 420 }
    );
    const layout = computeLayout(lowered, { x: 0, y: 0, width: 340, height: 420 });

    const zeroSector = findByTestId(layout, 'zero-sector')!;
    const zeroCanvas = findByTestId(zeroSector, 'swiftui-chart-canvas')!;
    assertNoNaNInVectorDrawList(zeroCanvas.props?.vectorDrawList as VectorDrawList);
    expect(findByTestId(zeroSector, 'swiftui-chart-legend')).toBeNull();

    const hiddenAxes = findByTestId(layout, 'hidden-axes-chart')!;
    expect(collectTextsFromLayout(hiddenAxes)).toEqual([]);
    const hiddenCanvas = findByTestId(hiddenAxes, 'swiftui-chart-canvas')!;
    assertNoNaNInVectorDrawList(hiddenCanvas.props?.vectorDrawList as VectorDrawList);

    const rendered = await renderSceneWithSkia(layout, { width: 340, height: 420, scale: 1 });
    expect(rendered.png.length).toBeGreaterThan(200);
  });
});

function findSceneInputByTestId(node: SceneNodeInput, testID: string): SceneNodeInput | null {
  if (node.testID === testID) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findSceneInputByTestId(child, testID);
      if (found) return found;
    }
  }
  return null;
}
