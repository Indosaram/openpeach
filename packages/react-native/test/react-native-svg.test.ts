import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { computeLayout } from '../../core/src/scene.ts';
import { renderSceneWithSkia } from '../../core/src/skia-renderer.ts';
import {
  bundleReactNativeApp,
  createFabricRoot as createOpenPeachRoot,
  resetCommunityStubDiagnostics,
} from '../src/index.ts';
import {
  hasTurboExpoModuleBinding,
  resetTurboExpoModuleBindings,
  resolveTurboExpoModuleBinding,
} from '../src/turbomodule-resolver.ts';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Polygon,
  Polyline,
  RadialGradient,
  Rect,
  Stop,
  SvgXml,
  TSpan,
  Text as SvgText,
  parseSvgXmlToVectorDrawList,
} from '../src/runtime/svg.ts';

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

function readPixel(
  rgba: Uint8Array,
  width: number,
  x: number,
  y: number
): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!, rgba[idx + 3]!];
}

describe('Todo 9: react-native-svg Primitive Components -> VectorDrawList Lowering', () => {
  beforeEach(() => {
    resetTurboExpoModuleBindings();
    resetCommunityStubDiagnostics();
  });

  test('Happy path: renders LinearGradient Rect, stroked Circle, and Path via CanvasKit with verified pixel output', async () => {
    const root = createOpenPeachRoot();
    const element = React.createElement(
      Svg,
      { width: 100, height: 100, viewBox: '0 0 100 100', testID: 'hero-svg' },
      React.createElement(
        Defs,
        null,
        React.createElement(
          LinearGradient,
          { id: 'bgGrad', x1: '0%', y1: '0%', x2: '100%', y2: '0%' },
          React.createElement(Stop, { offset: '0%', stopColor: '#FF0000' }),
          React.createElement(Stop, { offset: '100%', stopColor: '#0000FF' })
        )
      ),
      React.createElement(Rect, {
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        fill: 'url(#bgGrad)',
      }),
      React.createElement(Circle, {
        cx: 50,
        cy: 50,
        r: 30,
        fill: 'none',
        stroke: '#00FF00',
        strokeWidth: 4,
      }),
      React.createElement(Path, {
        d: 'M 40 50 L 60 50',
        stroke: '#FFFFFF',
        strokeWidth: 4,
        strokeLinecap: 'round',
      })
    );

    const scene = root.render(element)?.children[0] ?? null;
    expect(scene).not.toBeNull();
    expect(scene?.testID).toBe('hero-svg');
    expect(scene?.props?.vectorDrawList).toBeDefined();
    expect(scene?.props?.vectorDrawList?.viewBox).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    expect(scene?.props?.vectorDrawList?.ops.length).toBe(3);

    const layout = computeLayout(scene as any, { x: 0, y: 0, width: 100, height: 100 });
    const rendered = await renderSceneWithSkia(layout, {
      width: 100,
      height: 100,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });

    expect(rendered.width).toBe(100);
    expect(rendered.height).toBe(100);

    // Distinct gradient pixel values at (10, 50) [left / red-heavy] vs (90, 50) [right / blue-heavy]
    const [rLeft, gLeft, bLeft, aLeft] = readPixel(rendered.rgba, rendered.width, 10, 50);
    const [rRight, gRight, bRight, aRight] = readPixel(rendered.rgba, rendered.width, 90, 50);

    expect(aLeft).toBe(255);
    expect(aRight).toBe(255);
    expect(rLeft).toBeGreaterThan(200);
    expect(bLeft).toBeLessThan(60);
    expect(bRight).toBeGreaterThan(200);
    expect(rRight).toBeLessThan(60);
    expect(rLeft).toBeGreaterThan(rRight + 140);
    expect(bRight).toBeGreaterThan(bLeft + 140);
    expect(gLeft).toBeLessThan(20);
    expect(gRight).toBeLessThan(20);

    // Stroked green circle perimeter at top (50, 20) and right (80, 50)
    const [rTop, gTop, bTop] = readPixel(rendered.rgba, rendered.width, 50, 20);
    const [rEdge, gEdge, bEdge] = readPixel(rendered.rgba, rendered.width, 80, 50);
    expect(gTop).toBeGreaterThan(200);
    expect(rTop).toBeLessThan(40);
    expect(bTop).toBeLessThan(40);
    expect(gEdge).toBeGreaterThan(200);
    expect(rEdge).toBeLessThan(40);
    expect(bEdge).toBeLessThan(40);

    // Center white path stroke at (50, 50)
    const [rCenter, gCenter, bCenter] = readPixel(rendered.rgba, rendered.width, 50, 50);
    expect(rCenter).toBeGreaterThan(220);
    expect(gCenter).toBeGreaterThan(220);
    expect(bCenter).toBeGreaterThan(220);

    root.unmount();
  });

  test('Lowers all primitives: RadialGradient, ClipPath, G, Ellipse, Line, Polyline, Polygon, Text & TSpan', async () => {
    const root = createOpenPeachRoot();
    const element = React.createElement(
      Svg,
      { width: 120, height: 120, viewBox: '0 0 120 120', testID: 'all-primitives' },
      React.createElement(
        Defs,
        null,
        React.createElement(
          RadialGradient,
          { id: 'rad', cx: '50%', cy: '50%', r: '50%' },
          React.createElement(Stop, { offset: '0%', stopColor: '#FFFF00', stopOpacity: 1 }),
          React.createElement(Stop, { offset: '100%', stopColor: '#FF0000', stopOpacity: 0.8 })
        ),
        React.createElement(
          ClipPath,
          { id: 'leftHalf' },
          React.createElement(Rect, { x: 0, y: 0, width: 60, height: 120 })
        )
      ),
      // Clipped red/yellow radial gradient rect: only left half [0..60] should paint
      React.createElement(Rect, {
        x: 0,
        y: 0,
        width: 120,
        height: 120,
        fill: 'url(#rad)',
        clipPath: 'url(#leftHalf)',
      }),
      // Group with transform, opacity, and inherited stroke
      React.createElement(
        G,
        { transform: 'translate(10, 10) scale(1)', opacity: 0.9, stroke: '#112233', strokeWidth: 2 },
        React.createElement(Ellipse, { cx: 30, cy: 30, rx: 12, ry: 8, fill: '#00AAFF' }),
        React.createElement(Line, {
          x1: 5,
          y1: 5,
          x2: 20,
          y2: 20,
          strokeDasharray: '4,2',
          strokeDashoffset: 1,
        }),
        React.createElement(Polyline, { points: '0,40 10,50 20,40', fill: 'none' }),
        React.createElement(Polygon, {
          points: '30,60 40,80 20,80',
          fill: '#22CC44',
          fillRule: 'evenodd',
        })
      ),
      React.createElement(
        SvgText,
        { x: 10, y: 105, fontSize: 12, fill: '#111111' },
        React.createElement(TSpan, null, 'Hello '),
        React.createElement(TSpan, { fill: '#0000FF', fontWeight: 'bold' }, 'SVG')
      )
    );

    const scene = root.render(element)?.children[0] ?? null;
    const drawList = scene?.props?.vectorDrawList;
    expect(drawList).toBeDefined();
    expect(drawList!.ops.length).toBe(3);

    // 1. Clipped rect with radialGradient
    const clipOp = drawList!.ops[0]!;
    expect(clipOp.type).toBe('clipPath');
    if (clipOp.type === 'clipPath') {
      expect(clipOp.clipOps.length).toBe(1);
      expect(clipOp.children.length).toBe(1);
      const innerRect = clipOp.children[0]!;
      expect(innerRect.type).toBe('rect');
      if (innerRect.type === 'rect') {
        expect(innerRect.paint?.fill).toMatchObject({
          kind: 'radialGradient',
          cx: 0.5,
          cy: 0.5,
          r: 0.5,
        });
      }
    }

    // 2. Group with ellipse, line, polyline, polygon
    const groupOp = drawList!.ops[1]!;
    expect(groupOp.type).toBe('group');
    if (groupOp.type === 'group') {
      expect(groupOp.children.map((c) => c.type)).toEqual([
        'ellipse',
        'line',
        'polyline',
        'polygon',
      ]);
      const lineOp = groupOp.children[1]!;
      if (lineOp.type === 'line') {
        expect(lineOp.paint?.strokeDashArray).toEqual([4, 2]);
        expect(lineOp.paint?.strokeDashOffset).toBe(1);
      }
    }

    // 3. Text with styled TSpans
    const textOp = drawList!.ops[2]!;
    expect(textOp.type).toBe('group');
    if (textOp.type === 'group') {
      expect(textOp.children.length).toBe(2);
      expect(textOp.children[0]?.type).toBe('text');
      expect(textOp.children[1]?.type).toBe('text');
    }

    // Render through CanvasKit to verify ClipPath actually clips right half
    const layout = computeLayout(scene as any, { x: 0, y: 0, width: 120, height: 120 });
    const rendered = await renderSceneWithSkia(layout, {
      width: 120,
      height: 120,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });

    // Inside clip (25, 110) has radial gradient paint (not pure white)
    const [rIn, gIn, bIn] = readPixel(rendered.rgba, rendered.width, 25, 110);
    expect(rIn).toBeGreaterThan(200);
    expect(bIn).toBeLessThan(120);

    // Outside clip (100, 10) remains untouched white background
    const [rOut, gOut, bOut] = readPixel(rendered.rgba, rendered.width, 100, 10);
    expect(rOut).toBe(255);
    expect(gOut).toBe(255);
    expect(bOut).toBe(255);

    root.unmount();
  });

  test('SvgXml parses XML with defs, gradients, inline CSS styles, and renders via CanvasKit', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <!-- Sample icon -->
      <svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">
        <defs>
          <linearGradient id="xmlGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#00FF00" />
            <stop offset="100%" stop-color="#0000FF" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="80" height="80" fill="url(#xmlGrad)" />
        <path d="M 10 40 L 70 40" style="stroke: #FF0000; stroke-width: 6; stroke-linecap: round;" />
        <text x="10" y="70" font-size="10" fill="#FFFFFF">A &amp; B</text>
      </svg>`;

    const root = createOpenPeachRoot();
    const scene = root.render(React.createElement(SvgXml, { xml, testID: 'xml-icon' }))?.children[0] ?? null;
    expect(scene).not.toBeNull();
    expect(scene?.props?.vectorDrawList?.viewBox).toEqual({
      x: 0,
      y: 0,
      width: 80,
      height: 80,
    });
    expect(scene?.props?.vectorDrawList?.ops.length).toBe(3);

    const textOp = scene?.props?.vectorDrawList?.ops[2];
    expect(textOp?.type).toBe('text');
    if (textOp?.type === 'text') {
      expect(textOp.text).toBe('A & B');
    }

    const layout = computeLayout(scene as any, { x: 0, y: 0, width: 80, height: 80 });
    const rendered = await renderSceneWithSkia(layout, {
      width: 80,
      height: 80,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });

    // Left gradient pixel (8, 20) is green-dominant; right (72, 20) is blue-dominant
    const [rL, gL, bL] = readPixel(rendered.rgba, rendered.width, 8, 20);
    const [rR, gR, bR] = readPixel(rendered.rgba, rendered.width, 72, 20);
    expect(gL).toBeGreaterThan(200);
    expect(bL).toBeLessThan(60);
    expect(bR).toBeGreaterThan(200);
    expect(gR).toBeLessThan(60);
    expect(rL).toBeLessThan(30);
    expect(rR).toBeLessThan(30);

    // Center red path stroke at (40, 40)
    const [rM, gM, bM] = readPixel(rendered.rgba, rendered.width, 40, 40);
    expect(rM).toBeGreaterThan(220);
    expect(gM).toBeLessThan(30);
    expect(bM).toBeLessThan(30);

    root.unmount();
  });

  test('Failure path: undefined url(#missing) fill/clipPath and empty/malformed SvgXml fall back safely with zero exceptions', async () => {
    const root = createOpenPeachRoot();

    // 1. Undefined gradient and clipPath references
    const missingRefEl = React.createElement(
      Svg,
      { width: 60, height: 60, viewBox: '0 0 60 60', testID: 'missing-ref-svg' },
      React.createElement(Rect, {
        x: 0,
        y: 0,
        width: 60,
        height: 60,
        fill: 'url(#missing)',
        stroke: 'url(#missingStroke)',
        clipPath: 'url(#missingClip)',
      })
    );

    const missingScene = root.render(missingRefEl)?.children[0] ?? null;
    expect(missingScene).not.toBeNull();
    const ops = missingScene?.props?.vectorDrawList?.ops ?? [];
    expect(ops.length).toBe(1);
    expect(ops[0]?.type).toBe('rect');
    if (ops[0]?.type === 'rect') {
      expect(ops[0].paint?.fill).toBe('none');
      expect(ops[0].paint?.stroke).toBe('none');
    }

    // CanvasKit renders safely and leaves white background untouched (transparent/none fill)
    const layout = computeLayout(missingScene as any, { x: 0, y: 0, width: 60, height: 60 });
    const rendered = await renderSceneWithSkia(layout, {
      width: 60,
      height: 60,
      scale: 1,
      backgroundColor: '#FFFFFF',
    });
    const [r, g, b, a] = readPixel(rendered.rgba, rendered.width, 30, 30);
    expect([r, g, b, a]).toEqual([255, 255, 255, 255]);

    // 2. Empty SvgXml xml=""
    const emptyXmlScene =
      root.render(
        React.createElement(SvgXml, { xml: '', width: 40, height: 40, testID: 'empty-xml' })
      )?.children[0] ?? null;
    expect(emptyXmlScene).not.toBeNull();
    expect(emptyXmlScene?.props?.vectorDrawList?.ops).toEqual([]);

    // 3. Null, whitespace, and malformed XML never throw
    expect(parseSvgXmlToVectorDrawList(null)).toEqual({ ops: [] });
    expect(parseSvgXmlToVectorDrawList('   \n\t  ')).toEqual({ ops: [] });
    expect(() =>
      parseSvgXmlToVectorDrawList('<svg viewBox="bad"><rect width="NaN" height="-5" /><unclosed')
    ).not.toThrow();

    root.unmount();
  });

  test('TurboModule resolver & bundler resolve react-native-svg to runtime/svg.ts without community stub fallback', async () => {
    expect(hasTurboExpoModuleBinding('react-native-svg')).toBe(true);
    const entry = resolveTurboExpoModuleBinding('react-native-svg');
    expect(entry).toBeDefined();
    expect(entry?.hostModulePath.replace(/\\/g, '/')).toEndWith('runtime/svg.ts');
    const svgHostPath = entry!.hostModulePath;

    const tmpDir = makeTempDir('op-t9-rn-svg-');
    const entryFile = path.join(tmpDir, 'App.tsx');
    fs.writeFileSync(
      entryFile,
      `
import React from 'react';
import Svg, { Path, Rect, Circle, Defs, LinearGradient, Stop, SvgXml } from 'react-native-svg';

export default function App() {
  return React.createElement(
    Svg,
    { width: 50, height: 50, viewBox: '0 0 50 50' },
    React.createElement(
      Defs,
      null,
      React.createElement(
        LinearGradient,
        { id: 'g', x1: '0%', y1: '0%', x2: '100%', y2: '0%' },
        React.createElement(Stop, { offset: '0%', stopColor: '#111111' }),
        React.createElement(Stop, { offset: '100%', stopColor: '#EEEEEE' })
      )
    ),
    React.createElement(Rect, { x: 0, y: 0, width: 50, height: 50, fill: 'url(#g)' }),
    React.createElement(Circle, { cx: 25, cy: 25, r: 10, stroke: '#00FF00', strokeWidth: 2, fill: 'none' }),
    React.createElement(Path, { d: 'M 10 25 L 40 25', stroke: '#FF0000' })
  );
}
export { SvgXml };
`,
      'utf8'
    );

    const bundled = await bundleReactNativeApp({ entryPath: entryFile });
    expect(bundled.bytes).toBeGreaterThan(0);
    expect(bundled.code).toContain(JSON.stringify(svgHostPath));
    expect(bundled.code).not.toContain('openpeach-rn-community-stub');
    expect(bundled.diagnostics.length).toBe(0);
    const warned = (globalThis as { __openpeachCommunityStubWarned?: Set<string> })
      .__openpeachCommunityStubWarned;
    expect(warned?.has('react-native-svg') ?? false).toBe(false);

    // Execute the bundled app module and verify it produces a populated VectorDrawList
    const mod = await bundled.loadModule<{ default: React.FC }>();
    const root = createOpenPeachRoot();
    const scene = root.render(React.createElement(mod.default))?.children[0] ?? null;
    expect(scene?.props?.vectorDrawList?.ops.length).toBe(3);
    root.unmount();
  });
});
