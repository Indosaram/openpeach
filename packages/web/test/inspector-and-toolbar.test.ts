import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { DEVICE_PRESETS } from '../../core/src/device-presets.ts';
import {
  buildCaptureFilename,
  DEVICE_TOOLBAR_PRESETS,
  FrameTimeTracker,
  generateQrSvg,
  getOrientedPreset,
  hitTestSceneTree,
  resolveToolbarPreset,
} from '../src/inspector-controller.ts';

const WEB_PUBLIC_DIR = path.resolve(import.meta.dir, '../public');
const INDEX_HTML_PATH = path.join(WEB_PUBLIC_DIR, 'index.html');
const COMPOSITOR_WORKER_PATH = path.join(WEB_PUBLIC_DIR, 'compositor-worker.js');

describe('Track P2 — hitTestSceneTree (Layout / SceneTree Inspector)', () => {
  const sampleTree = {
    id: 'root',
    type: 'Root',
    frame: { x: 0, y: 0, width: 402, height: 874 },
    style: { backgroundColor: '#0f172a' },
    children: [
      {
        id: 'header-card',
        type: 'View',
        frame: { x: 16, y: 64, width: 370, height: 120 },
        style: {
          backgroundColor: '#1e293b',
          borderRadius: 16,
          paddingTop: 12,
          paddingRight: 16,
          paddingBottom: 12,
          paddingLeft: 16,
          marginBottom: 8,
        },
        children: [
          {
            id: 'title-text',
            type: 'Text',
            text: 'StepCounter',
            accessibilityLabel: 'Step Counter Heading',
            frame: { x: 32, y: 80, width: 200, height: 32 },
            style: { color: '#f8fafc', fontSize: 24, fontWeight: '700' },
          },
          {
            id: 'hidden-overlay',
            type: 'View',
            frame: { x: 32, y: 80, width: 200, height: 32 },
            style: { opacity: 0, backgroundColor: '#ef4444' },
          },
        ],
      },
      {
        id: 'bottom-sheet',
        type: 'View',
        frame: { x: 16, y: 140, width: 370, height: 100 },
        style: { backgroundColor: '#334155', borderRadius: 12 },
      },
    ],
  };

  test('returns deepest matching node with frame, padding/margin, style tokens, and ancestor path', () => {
    const hit = hitTestSceneTree(sampleTree, 60, 92);
    expect(hit).not.toBeNull();
    expect(hit!.id).toBe('title-text');
    expect(hit!.type).toBe('Text');
    expect(hit!.text).toBe('StepCounter');
    expect(hit!.label).toBe('Step Counter Heading');
    expect(hit!.frame).toEqual({ x: 32, y: 80, width: 200, height: 32 });
    expect(hit!.style.color).toBe('#f8fafc');
    expect(hit!.style.fontSize).toBe(24);
    expect(hit!.style.fontWeight).toBe('700');
    expect(hit!.depth).toBe(2);
    expect(hit!.ancestorPath).toEqual(['Root#root', 'View#header-card', 'Text#title-text']);
  });

  test('prefers topmost sibling in z-order when siblings overlap and reads padding/margin', () => {
    // (50, 160) lies in both header-card (y:64..184) and bottom-sheet (y:140..240)
    const overlapHit = hitTestSceneTree(sampleTree, 50, 160);
    expect(overlapHit).not.toBeNull();
    expect(overlapHit!.id).toBe('bottom-sheet');

    // (300, 100) lies only inside header-card
    const cardHit = hitTestSceneTree(sampleTree, 300, 100);
    expect(cardHit).not.toBeNull();
    expect(cardHit!.id).toBe('header-card');
    expect(cardHit!.padding).toEqual({ top: 12, right: 16, bottom: 12, left: 16 });
    expect(cardHit!.margin).toEqual({ top: 0, right: 0, bottom: 8, left: 0 });
    expect(cardHit!.style.borderRadius).toBe(16);
  });

  test('hit-tests real OpenPeach /api/scene presentationRect & modelRect nodes with testID', () => {
    const liveApiScene = {
      type: 'View',
      testID: 'root-screen',
      modelRect: { x: 0, y: 0, width: 402, height: 874 },
      presentationRect: { x: 0, y: 0, width: 402, height: 874 },
      style: { backgroundColor: '#0c0f16' },
      children: [
        {
          type: 'Pressable',
          testID: 'increment-btn',
          modelRect: { x: 24, y: 200, width: 180, height: 48 },
          presentationRect: { x: 24, y: 210, width: 180, height: 48 },
          presentationTransform: { translateY: 10 },
          style: { backgroundColor: '#2563eb', borderRadius: 12 },
          children: [
            {
              type: 'Text',
              text: '+1 Step',
              modelRect: { x: 64, y: 222, width: 100, height: 24 },
              style: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
            },
          ],
        },
      ],
    };

    const hitText = hitTestSceneTree(liveApiScene, 90, 230);
    expect(hitText).not.toBeNull();
    expect(hitText!.type).toBe('Text');
    expect(hitText!.text).toBe('+1 Step');
    expect(hitText!.frame).toEqual({ x: 64, y: 222, width: 100, height: 24 });
    expect(hitText!.ancestorPath).toEqual([
      'View#root-screen',
      'Pressable#increment-btn',
      'Text("+1 Step")',
    ]);

    // Presentation rect shifted down to y=210..258; hitting y=252 hits Pressable via presentationRect
    const hitBtn = hitTestSceneTree(liveApiScene, 40, 252);
    expect(hitBtn).not.toBeNull();
    expect(hitBtn!.id).toBe('increment-btn');
    expect(hitBtn!.frame).toEqual({ x: 24, y: 210, width: 180, height: 48 });
  });

  test('returns null on miss or malformed inputs without throwing', () => {
    expect(hitTestSceneTree(sampleTree, 500, 500)).toBeNull();
    expect(hitTestSceneTree(sampleTree, -10, 50)).toBeNull();
    expect(hitTestSceneTree(null, 50, 50)).toBeNull();
    expect(hitTestSceneTree(undefined, 50, 50)).toBeNull();
    expect(hitTestSceneTree('not-an-object', 50, 50)).toBeNull();
    expect(hitTestSceneTree({}, 50, 50)).toBeNull();
    expect(hitTestSceneTree(sampleTree, Number.NaN, 50)).toBeNull();
    expect(hitTestSceneTree(sampleTree, 50, Number.POSITIVE_INFINITY)).toBeNull();
  });

  test('hits overflowing children inside non-clipping containers with full ancestor path', () => {
    const overflowTree = {
      id: 'root',
      type: 'Root',
      frame: { x: 0, y: 0, width: 400, height: 800 },
      children: [
        {
          id: 'unclipped-card',
          type: 'View',
          frame: { x: 20, y: 20, width: 100, height: 100 },
          style: { overflow: 'visible' },
          children: [
            {
              id: 'floating-badge',
              type: 'View',
              frame: { x: 150, y: 40, width: 40, height: 40 },
              style: { backgroundColor: '#ef4444' },
            },
          ],
        },
      ],
    };

    const hit = hitTestSceneTree(overflowTree, 165, 55);
    expect(hit).not.toBeNull();
    expect(hit!.id).toBe('floating-badge');
    expect(hit!.depth).toBe(2);
    expect(hit!.ancestorPath).toEqual(['Root#root', 'View#unclipped-card', 'View#floating-badge']);
  });

  test('culls clipped off-screen children inside overflow:hidden, masksToBounds, and ScrollView containers', () => {
    const clippedTree = {
      id: 'root',
      type: 'Root',
      frame: { x: 0, y: 0, width: 400, height: 800 },
      children: [
        {
          id: 'hidden-panel',
          type: 'View',
          frame: { x: 20, y: 20, width: 100, height: 100 },
          style: { overflow: 'hidden' },
          children: [
            {
              id: 'visible-inside-hidden',
              type: 'Text',
              text: 'Visible',
              frame: { x: 30, y: 30, width: 60, height: 24 },
            },
            {
              id: 'clipped-outside-hidden',
              type: 'View',
              frame: { x: 200, y: 30, width: 80, height: 40 },
            },
          ],
        },
        {
          id: 'masked-panel',
          type: 'View',
          frame: { x: 20, y: 160, width: 100, height: 100 },
          masksToBounds: true,
          children: [
            {
              id: 'clipped-outside-masked',
              type: 'View',
              frame: { x: 200, y: 180, width: 80, height: 40 },
            },
          ],
        },
        {
          id: 'feed-scroll',
          type: 'ScrollView',
          frame: { x: 20, y: 300, width: 200, height: 150 },
          scrollOffsetY: 120,
          children: [
            {
              id: 'scrolled-out-top',
              type: 'View',
              frame: { x: 20, y: 310, width: 180, height: 40 }, // visual y: 190..230 (above ScrollView)
            },
            {
              id: 'scrolled-into-view',
              type: 'Text',
              text: 'Row 4',
              frame: { x: 20, y: 460, width: 180, height: 40 }, // visual y: 340..380 (inside ScrollView)
            },
            {
              id: 'scrolled-below-bottom',
              type: 'View',
              frame: { x: 20, y: 700, width: 180, height: 40 }, // visual y: 580..620 (below ScrollView)
            },
          ],
        },
      ],
    };

    // Visible child inside overflow:hidden is hit
    const visHit = hitTestSceneTree(clippedTree, 45, 40);
    expect(visHit?.id).toBe('visible-inside-hidden');
    expect(visHit?.ancestorPath).toEqual([
      'Root#root',
      'View#hidden-panel',
      'Text#visible-inside-hidden',
    ]);

    // Clipped off-screen children fall through to root (or non-clipped sibling), NOT the clipped children
    expect(hitTestSceneTree(clippedTree, 230, 45)?.id).toBe('root');
    expect(hitTestSceneTree(clippedTree, 230, 195)?.id).toBe('root');
    expect(hitTestSceneTree(clippedTree, 150, 210)?.id).toBe('root');
    expect(hitTestSceneTree(clippedTree, 60, 600)?.id).toBe('root');

    // Scrolled-into-view child inside ScrollView IS hit with scrolled visual frame
    const rowHit = hitTestSceneTree(clippedTree, 60, 360);
    expect(rowHit?.id).toBe('scrolled-into-view');
    expect(rowHit?.frame).toEqual({ x: 20, y: 340, width: 180, height: 40 });
    expect(rowHit?.ancestorPath).toEqual([
      'Root#root',
      'ScrollView#feed-scroll',
      'Text#scrolled-into-view',
    ]);
  });

  test('handles 4,807-node clipped panel tree accurately on hit and miss', () => {
    const panels = Array.from({ length: 6 }, (_, p) => ({
      id: `panel-${p}`,
      type: 'ScrollView',
      frame: { x: p * 120, y: 0, width: 100, height: 600 },
      style: { overflow: 'hidden' },
      children: Array.from({ length: 800 }, (_, i) => ({
        id: `p${p}-item-${i}`,
        type: 'View',
        frame: { x: p * 120 + 8, y: i * 40, width: 84, height: 32 },
      })),
    }));
    const bigTree = {
      id: 'big-root',
      type: 'Root',
      frame: { x: 0, y: 0, width: 720, height: 600 },
      children: panels,
    };

    const hit = hitTestSceneTree(bigTree, 2 * 120 + 20, 5 * 40 + 10);
    expect(hit?.id).toBe('p2-item-5');
    expect(hit?.ancestorPath).toEqual(['Root#big-root', 'ScrollView#panel-2', 'View#p2-item-5']);

    // Miss outside all clipped panels (y=650 is below panel-2's height 600, even though item-20 is at y=800)
    expect(hitTestSceneTree(bigTree, 2 * 120 + 20, 810)).toBeNull();
  });
});

describe('Track P2 — FrameTimeTracker (Live FPS & p95 HUD)', () => {
  test('computes rolling FPS, lastFrameMs, avgFrameMs, and p95FrameMs accurately', () => {
    const tracker = new FrameTimeTracker(100);
    expect(tracker.getMetrics()).toEqual({
      fps: 0,
      lastFrameMs: 0,
      avgFrameMs: 0,
      p95FrameMs: 0,
      sampleCount: 0,
    });

    // 19 frames at 16.0ms + 1 spike frame at 40.0ms -> p95 (index 18 or 19) catches the spike
    let ts = 1000;
    tracker.recordTimestamp(ts);
    for (let i = 0; i < 19; i++) {
      ts += 16;
      tracker.recordTimestamp(ts);
    }
    ts += 40;
    const metrics = tracker.recordTimestamp(ts);

    expect(metrics.sampleCount).toBe(20);
    expect(metrics.lastFrameMs).toBe(40);
    expect(metrics.p95FrameMs).toBe(16); // ceil(0.95*20)-1 = 18 -> 19th sorted element = 16ms
    // Add one more spike so top 5% (>=2 samples out of 21) is 40ms
    ts += 42;
    const metricsWithTwoSpikes = tracker.recordTimestamp(ts);
    expect(metricsWithTwoSpikes.p95FrameMs).toBe(40);
    expect(metricsWithTwoSpikes.fps).toBeGreaterThan(45);
    expect(metricsWithTwoSpikes.fps).toBeLessThan(65);

    tracker.reset();
    expect(tracker.getMetrics().sampleCount).toBe(0);
  });

  test('ignores invalid durations and respects rolling window size', () => {
    const tracker = new FrameTimeTracker(10);
    tracker.recordFrameDuration(-5);
    tracker.recordFrameDuration(Number.NaN);
    expect(tracker.getMetrics().sampleCount).toBe(0);

    for (let i = 0; i < 25; i++) {
      tracker.recordFrameDuration(10);
    }
    const m = tracker.getMetrics();
    expect(m.sampleCount).toBe(10);
    expect(m.fps).toBe(100);
    expect(m.p95FrameMs).toBe(10);
  });
});

describe('Track P2 — generateQrSvg (Pure-SVG Offline QR Share)', () => {
  test('generates deterministic, valid pure-SVG QR markup for short and long URLs', () => {
    const shortUrl = 'http://127.0.0.1:4173/previews/qa-1/';
    const svg1 = generateQrSvg(shortUrl);
    const svg2 = generateQrSvg(shortUrl);

    expect(svg1).toBe(svg2);
    expect(svg1.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg1.endsWith('</svg>')).toBe(true);
    expect(svg1).toContain('viewBox="0 0 ');
    expect(svg1).toContain('<rect x="');
    expect(svg1).toContain('aria-label="QR code for http://127.0.0.1:4173/previews/qa-1/"');

    const longUrl = 'https://previews.openpeach.dev/org/project/previews/pr-128-stepcounter-visual-qa/index.html?device=iphone-16-pro';
    const longSvg = generateQrSvg(longUrl, { size: 200 });
    expect(longSvg).toContain('width="200" height="200"');
    expect(longSvg.startsWith('<svg')).toBe(true);
  });

  test('rejects empty or whitespace-only URLs', () => {
    expect(() => generateQrSvg('')).toThrow(/non-empty/);
    expect(() => generateQrSvg('   ')).toThrow(/non-empty/);
  });
});

describe('Track P2 — Device Presets, Rotation, Safe Area Math & Capture Filename', () => {
  test('exposes all 4 toolbar presets and rotates dimensions + Safe Area insets cleanly', () => {
    const names = DEVICE_TOOLBAR_PRESETS.map((p) => p.name);
    expect(names).toEqual([
      DEVICE_PRESETS['iphone-17-pro'].name,
      'iPhone SE',
      'iPad Air',
      DEVICE_PRESETS['pixel-9'].name,
    ]);

    const portrait = getOrientedPreset('iphone-16-pro', 'portrait');
    expect(portrait.width).toBe(402);
    expect(portrait.height).toBe(874);
    expect(portrait.safeArea).toEqual({ top: 62, bottom: 34, left: 0, right: 0 });

    const landscape = getOrientedPreset('iphone-16-pro', 'landscape');
    expect(landscape.orientation).toBe('landscape');
    expect(landscape.width).toBe(874);
    expect(landscape.height).toBe(402);
    expect(landscape.safeArea).toEqual({ top: 0, bottom: 20, left: 62, right: 62 });

    const seLandscape = getOrientedPreset('iphone-se', 'landscape');
    expect(seLandscape.width).toBe(667);
    expect(seLandscape.height).toBe(375);
    expect(seLandscape.safeArea).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });

    // Alias mapping back to core presets
    expect(resolveToolbarPreset('iphone-17-pro').id).toBe('iphone-16-pro');
    expect(resolveToolbarPreset('ipad-pro-11').id).toBe('ipad-air');
  });

  test('formats PNG screenshot filenames cleanly', () => {
    const fixedDate = new Date(2026, 3, 15, 9, 5, 3);
    expect(buildCaptureFilename('StepCounter Demo!', fixedDate)).toBe(
      'openpeach-stepcounter-demo-20260415-090503.png'
    );
    expect(buildCaptureFilename('', fixedDate)).toBe('openpeach-preview-20260415-090503.png');
  });
});

describe('Track P2 — index.html & compositor-worker.js structural & static-mode hygiene', () => {
  test('index.html includes Inspector, Perf HUD, Rotate, Safe Area, PNG Capture, and QR Share controls with zero extra root-absolute asset URLs', () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

    const requiredIds = [
      'collab-toolbar',
      'device-selector',
      'btn-rotate-device',
      'btn-toggle-safe-area',
      'btn-toggle-inspector',
      'btn-toggle-perf',
      'btn-capture-png',
      'btn-qr-share',
      'qr-share-popover',
      'qr-svg-container',
      'btn-copy-share-url',
      'safe-area-overlay',
      'inspector-overlay',
      'inspector-highlight-box',
      'inspector-dim-badge',
      'inspector-drawer',
      'perf-hud',
      'perf-fps',
      'perf-frame-ms',
      'perf-p95-ms',
    ];
    for (const id of requiredIds) {
      expect(html).toContain(`id="${id}"`);
    }

    // The toolbar menu is built from the runtime's DEVICE_TOOLBAR_PRESETS (checked live in
    // dashboard-shell.test.ts), so the page carries no literal device options or names.
    expect(html).toContain('window.OpenPeachBrowserRuntime.DEVICE_TOOLBAR_PRESETS');
    for (const preset of DEVICE_TOOLBAR_PRESETS) {
      expect(html).not.toContain(`value="${preset.id}"`);
      expect(html).not.toContain(preset.shortLabel);
    }

    // Only the single build.ts template script tag uses a root-absolute src="/..."
    const rootAbsoluteAttrs = html.match(/(?:src|href)=["']\/[^"']*["']/g) ?? [];
    expect(rootAbsoluteAttrs).toEqual(['src="/openpeach-browser-runtime.js"']);

    // Worker supports OffscreenCanvas PNG capture
    const workerSrc = fs.readFileSync(COMPOSITOR_WORKER_PATH, 'utf8');
    expect(workerSrc).toContain("msg.type === 'capture_png'");
    expect(workerSrc).toContain('capture_png_result');
  });
});
