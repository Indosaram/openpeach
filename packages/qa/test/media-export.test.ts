import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeLayout, type LayoutNode, type SceneNodeInput } from '../../core/src/scene.ts';
import { GoLiveResumer, SceneRecorder } from '../../streaming/src/recorder.ts';
import {
  APP_STORE_SIZE_PRESETS,
  FfmpegNotFoundError,
  captureCroppedScreenshot,
  captureIsolatedLayers,
  composeAppStoreScreenshot,
  decodePngToRgba,
  exportOprecToMedia,
  loadFramesFromSource,
  parseAppStorePlanYaml,
  parseCropArea,
  resolveBackgroundTheme,
  runAppStoreScreenshotPlan,
} from '../src/media-export.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function buildTestScene(step = 0): LayoutNode {
  const root: SceneNodeInput = {
    type: 'View',
    testID: 'scene-root',
    style: {
      width: 240,
      height: 360,
      backgroundColor: '#101828',
      flexDirection: 'column',
      padding: 16,
      gap: 16,
    },
    children: [
      {
        type: 'View',
        testID: 'header-banner',
        style: {
          height: 64,
          borderRadius: 12,
          backgroundColor: step % 2 === 0 ? '#2563EB' : '#7C3AED',
          justifyContent: 'center',
          alignItems: 'center',
        },
        children: [
          {
            type: 'Text',
            testID: 'header-title',
            text: `OpenPeach Frame ${step}`,
            style: { fontSize: 16, fontWeight: '700', color: '#FFFFFF' },
          },
        ],
      },
      {
        type: 'View',
        testID: 'cta-button',
        style: {
          width: 160,
          height: 52,
          borderRadius: 14,
          backgroundColor: '#EF4444',
          justifyContent: 'center',
          alignItems: 'center',
          marginLeft: step * 8,
        },
        children: [
          {
            type: 'Text',
            testID: 'cta-label',
            text: 'Subscribe Now',
            style: { fontSize: 15, fontWeight: '700', color: '#FFFFFF' },
          },
        ],
      },
      {
        type: 'View',
        testID: 'green-badge',
        style: {
          width: 100,
          height: 44,
          borderRadius: 10,
          backgroundColor: '#10B981',
        },
      },
    ],
  };

  return computeLayout(root, { x: 0, y: 0, width: 240, height: 360 });
}

function samplePixel(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!, rgba[idx + 3]!];
}

describe('advanced screenshot capture & real layer isolation', () => {
  test('captureCroppedScreenshot crops accurately by area, testID, text, and shellOnly', async () => {
    const scene = buildTestScene(0);
    const outDir = makeTempDir('openpeach-crop-');

    // 1. Area crop in logical device points scaled by 2x
    expect(parseCropArea('10,20,80,40')).toEqual({ x: 10, y: 20, width: 80, height: 40 });
    const areaShot = await captureCroppedScreenshot(scene, {
      area: '16,16,208,64',
      width: 240,
      height: 360,
      scale: 2,
      outPath: path.join(outDir, 'area.png'),
    });
    expect(areaShot.matchedBy).toBe('area');
    expect(areaShot.width).toBe(416);
    expect(areaShot.height).toBe(128);
    expect(fs.existsSync(areaShot.outputPath!)).toBe(true);
    const decodedArea = await decodePngToRgba(areaShot.png);
    expect(decodedArea.width).toBe(416);
    expect(decodedArea.height).toBe(128);

    // 2. Crop by testID (`green-badge`, solid #10B981)
    const idShot = await captureCroppedScreenshot(scene, {
      id: 'green-badge',
      width: 240,
      height: 360,
      scale: 2,
    });
    expect(idShot.matchedBy).toBe('id');
    expect(idShot.matchedTestID).toBe('green-badge');
    expect(idShot.width).toBe(200);
    expect(idShot.height).toBe(88);
    // Center pixel should be green (#10B981 -> R~16, G~185, B~129)
    const [r, g, b, a] = samplePixel(idShot.rgba, idShot.width, 100, 44);
    expect(a).toBe(255);
    expect(g).toBeGreaterThan(150);
    expect(r).toBeLessThan(60);
    expect(b).toBeGreaterThan(100);

    // 3. Crop by text ("Subscribe")
    const textShot = await captureCroppedScreenshot(scene, {
      text: 'Subscribe',
      padding: 4,
      width: 240,
      height: 360,
      scale: 2,
    });
    expect(textShot.matchedBy).toBe('text');
    expect(textShot.width).toBeGreaterThan(20);
    expect(textShot.height).toBeGreaterThan(16);

    // 4. `--shell-only` renders bezel rim on transparent canvas with transparent interior
    const shellShot = await captureCroppedScreenshot(scene, {
      shellOnly: true,
      width: 180,
      height: 320,
      scale: 1,
    });
    expect(shellShot.matchedBy).toBe('shell-only');
    expect(shellShot.width).toBeGreaterThan(180);
    expect(shellShot.height).toBeGreaterThan(320);
    const centerPx = samplePixel(
      shellShot.rgba,
      shellShot.width,
      Math.floor(shellShot.width / 2),
      Math.floor(shellShot.height / 2)
    );
    expect(centerPx[3]).toBe(0); // transparent screen center
  });

  test('captureIsolatedLayers performs real Skia re-renders and writes manifest.json', async () => {
    const scene = buildTestScene(0);
    const outDir = makeTempDir('openpeach-isolated-');

    const result = await captureIsolatedLayers(scene, ['cta-button', 'green-badge'], {
      outDir,
      width: 240,
      height: 360,
      scale: 2,
    });

    expect(fs.existsSync(path.join(outDir, 'full.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'background-without-layers.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'cta-button.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'green-badge.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'manifest.json'))).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    expect(manifest.viewport.pixelWidth).toBe(480);
    expect(manifest.viewport.pixelHeight).toBe(720);
    expect(manifest.layers.length).toBe(2);

    const greenMeta = manifest.layers.find((l: { id: string }) => l.id === 'green-badge');
    expect(greenMeta.found).toBe(true);
    expect(greenMeta.logicalRect.width).toBe(100);
    expect(greenMeta.logicalRect.height).toBe(44);
    expect(greenMeta.physicalRect.width).toBe(200);
    expect(greenMeta.physicalRect.height).toBe(88);
    expect(greenMeta.opaquePixelCount).toBeGreaterThan(10_000);

    // Inspect decoded pixels at the center of green-badge:
    const gx = greenMeta.physicalRect.x + Math.floor(greenMeta.physicalRect.width / 2);
    const gy = greenMeta.physicalRect.y + Math.floor(greenMeta.physicalRect.height / 2);

    const fullDecoded = await decodePngToRgba(result.fullPng);
    const bgDecoded = await decodePngToRgba(result.backgroundWithoutLayersPng);
    const greenDecoded = await decodePngToRgba(result.layerPngs['green-badge']!);

    // Full render has green pixel (#10B981) at (gx, gy)
    const fullPx = samplePixel(fullDecoded.rgba, fullDecoded.width, gx, gy);
    expect(fullPx[1]).toBeGreaterThan(150);

    // Background-without-layers has dark root background (#101828) at (gx, gy)
    const bgPx = samplePixel(bgDecoded.rgba, bgDecoded.width, gx, gy);
    expect(bgPx[0]).toBeLessThan(35);
    expect(bgPx[1]).toBeLessThan(40);
    expect(bgPx[2]).toBeLessThan(60);

    // Isolated green-badge.png has green pixel inside its bounds and alpha === 0 at (2, 2) outside!
    const layerInPx = samplePixel(greenDecoded.rgba, greenDecoded.width, gx, gy);
    expect(layerInPx[3]).toBe(255);
    expect(layerInPx[1]).toBeGreaterThan(150);

    const layerOutPx = samplePixel(greenDecoded.rgba, greenDecoded.width, 2, 2);
    expect(layerOutPx[3]).toBe(0);
  });
});

describe('App Store screenshot YAML plan & Skia composer', () => {
  test('parseAppStorePlanYaml parses presets, custom hex gradients, poses, and shot overrides', () => {
    const yaml = `
# Marketing batch plan
appName: "PeachPay"
locale: en-US
defaultBackground: peach
defaultTextPreset: bold-top
defaultPose: straight
sizes:
  - iphone-6-9
  - android-phone
shots:
  - id: home-hero
    headline: "Instant Mobile Previews"
    subheadline: "Render iOS & Android at 120fps"
    badge: "Zero-VM"
    pose: tilted-left
    background: midnight
  - id: custom-grad
    title: "Built for Ship Speed"
    subtitle: "Export marketing screens in one step"
    background: "#112233,#445566"
    textPreset: bottom-caption
    pose: cut-top
    sizes: [ipad-pro-13]
`;

    const plan = parseAppStorePlanYaml(yaml);
    expect(plan.appName).toBe('PeachPay');
    expect(plan.locale).toBe('en-US');
    expect(plan.sizes).toEqual(['iphone-6-9', 'android-phone']);
    expect(plan.shots.length).toBe(2);
    expect(plan.shots[0]).toMatchObject({
      id: 'home-hero',
      headline: 'Instant Mobile Previews',
      subheadline: 'Render iOS & Android at 120fps',
      badge: 'Zero-VM',
      pose: 'tilted-left',
      background: 'midnight',
    });
    expect(plan.shots[1]).toMatchObject({
      id: 'custom-grad',
      headline: 'Built for Ship Speed',
      background: '#112233,#445566',
      textPreset: 'bottom-caption',
      pose: 'cut-top',
      sizes: ['ipad-pro-13'],
    });
  });

  test('runAppStoreScreenshotPlan supports captureOnly, composeOnly, and real Skia multi-preset composition', async () => {
    const outDir = makeTempDir('openpeach-appstore-');
    const plan = parseAppStorePlanYaml(`
appName: "OpenPeach Demo"
sizes: [android-phone, iphone-6-1]
shots:
  - id: screen-1
    headline: "Ship Faster"
    subheadline: "Real Skia rasterization"
    background: peach
    textPreset: bold-top
    pose: tilted-right
  - id: screen-2
    headline: "Pixel Perfect"
    subheadline: "Custom gradient canvas"
    background: "#0F172A,#312E81"
    textPreset: bottom-caption
    pose: cut-top
    sizes: [android-phone]
`);

    // 1. `--capture-only` generates raw PNGs without composed marketing frames
    const capRes = await runAppStoreScreenshotPlan(plan, {
      outDir,
      captureOnly: true,
      captureShot: async (shot) => buildTestScene(shot.id === 'screen-1' ? 0 : 1),
    });
    expect(capRes.manifest.mode).toBe('capture-only');
    expect(fs.existsSync(path.join(outDir, 'raw', 'screen-1.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'raw', 'screen-2.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'android-phone', 'screen-1.png'))).toBe(false);

    // 2. `--compose-only` composites real CanvasKit/Skia marketing PNGs from captured raw PNGs
    const compRes = await runAppStoreScreenshotPlan(plan, {
      outDir,
      composeOnly: true,
    });
    expect(compRes.manifest.mode).toBe('compose-only');
    expect(compRes.manifest.outputs.length).toBe(3); // screen-1 x2 sizes + screen-2 x1 size
    expect(fs.existsSync(compRes.manifestPath)).toBe(true);

    const androidShotPath = path.join(outDir, 'android-phone', 'screen-1.png');
    const iphoneShotPath = path.join(outDir, 'iphone-6-1', 'screen-1.png');
    const cutTopShotPath = path.join(outDir, 'android-phone', 'screen-2.png');
    expect(fs.existsSync(androidShotPath)).toBe(true);
    expect(fs.existsSync(iphoneShotPath)).toBe(true);
    expect(fs.existsSync(cutTopShotPath)).toBe(true);

    const decodedAndroid = await decodePngToRgba(new Uint8Array(fs.readFileSync(androidShotPath)));
    expect(decodedAndroid.width).toBe(APP_STORE_SIZE_PRESETS['android-phone'].width);
    expect(decodedAndroid.height).toBe(APP_STORE_SIZE_PRESETS['android-phone'].height);

    const decodedIphone = await decodePngToRgba(new Uint8Array(fs.readFileSync(iphoneShotPath)));
    expect(decodedIphone.width).toBe(APP_STORE_SIZE_PRESETS['iphone-6-1'].width);
    expect(decodedIphone.height).toBe(APP_STORE_SIZE_PRESETS['iphone-6-1'].height);

    // Direct single compose verification for cut-bottom + centered text preset
    const rawPng = new Uint8Array(fs.readFileSync(path.join(outDir, 'raw', 'screen-1.png')));
    const customSingle = await composeAppStoreScreenshot({
      screenshotPng: rawPng,
      size: { id: 'android-phone', label: 'Small Test', width: 540, height: 960, platform: 'android', formFactor: 'phone' },
      headline: 'Centered Preview',
      subheadline: 'With cut-bottom pose',
      background: 'sunset',
      textPreset: 'centered',
      pose: 'cut-bottom',
    });
    expect(customSingle.width).toBe(540);
    expect(customSingle.height).toBe(960);
    expect(customSingle.png.byteLength).toBeGreaterThan(5000);
  });
});

describe('.oprec video / GIF / frame sequence export', () => {
  test('exportOprecToMedia exports evenly-spaced PNG frames and encodes MP4/GIF via ffmpeg when available', async () => {
    const dir = makeTempDir('openpeach-oprec-media-');

    // Record 6 real frames into an `.oprec` JSONL file
    const recorder = new SceneRecorder({ appName: 'media-demo', profile: 'iphone-17-pro', keyframeInterval: 3 });
    for (let i = 0; i < 6; i++) {
      const scene = buildTestScene(i);
      recorder.recordCommit({
        frameNumber: i + 1,
        displayTimestampMs: i * 100,
        sceneHash: `hash-${i}`,
        scene,
      });
    }
    const oprecPath = path.join(dir, 'session.oprec');
    fs.writeFileSync(oprecPath, recorder.toJSONL());

    // 1. Zero-dependency PNG frame sequence export (`frames`)
    const framesDir = path.join(dir, 'frames');
    const framesResult = await exportOprecToMedia(oprecPath, {
      format: 'frames',
      outPath: framesDir,
      frameCount: 4,
      width: 240,
      height: 360,
      scale: 1,
    });
    expect(framesResult.format).toBe('frames');
    expect(framesResult.frameCount).toBe(4);
    expect(framesResult.framePaths?.length).toBe(4);
    expect(framesResult.width).toBe(240);
    expect(framesResult.height).toBe(360);

    const frame1Bytes = new Uint8Array(fs.readFileSync(framesResult.framePaths![0]!));
    const frame4Bytes = new Uint8Array(fs.readFileSync(framesResult.framePaths![3]!));
    const dec1 = await decodePngToRgba(frame1Bytes);
    const dec4 = await decodePngToRgba(frame4Bytes);
    expect(dec1.width).toBe(240);
    expect(dec4.width).toBe(240);
    // Frame 0 and frame 5 have different header colors & button positions, so buffers must differ
    expect(Buffer.compare(frame1Bytes, frame4Bytes)).not.toBe(0);

    // 2. Actionable error when ffmpeg is missing
    await expect(
      exportOprecToMedia(oprecPath, {
        format: 'mp4',
        outPath: path.join(dir, 'missing.mp4'),
        ffmpegPath: null,
      })
    ).rejects.toBeInstanceOf(FfmpegNotFoundError);

    // 3. Real MP4 & GIF export via ffmpeg when installed
    if (Bun.which('ffmpeg')) {
      const mp4Path = path.join(dir, 'demo.mp4');
      const mp4Result = await exportOprecToMedia(oprecPath, {
        format: 'mp4',
        outPath: mp4Path,
        fps: 10,
        width: 240,
        height: 360,
        scale: 1,
      });
      expect(mp4Result.bytes).toBeGreaterThan(500);
      const mp4Buf = fs.readFileSync(mp4Path);
      expect(mp4Buf.subarray(4, 8).toString('ascii')).toBe('ftyp');

      const gifPath = path.join(dir, 'demo.gif');
      const gifResult = await exportOprecToMedia(oprecPath, {
        format: 'gif',
        outPath: gifPath,
        fps: 6,
        width: 240,
        height: 360,
        scale: 1,
      });
      expect(gifResult.bytes).toBeGreaterThan(500);
      const gifBuf = fs.readFileSync(gifPath);
      expect(gifBuf.subarray(0, 6).toString('ascii')).toBe('GIF89a');
    }
  });
});

describe('media-export Security & Edge-Case Regressions (P0-6, P1-7, P1-8)', () => {
  test('P0-6: rejects prototype keys in presets and confines shot.source inside baseDir', async () => {
    // Prototype keys in size presets must throw
    expect(() =>
      parseAppStorePlanYaml('sizes: [constructor]\nshots:\n  - id: s1\n    headline: Hi\n')
    ).toThrow(/Unknown App Store size preset/);
    expect(() =>
      parseAppStorePlanYaml('sizes: [toString]\nshots:\n  - id: s1\n    headline: Hi\n')
    ).toThrow(/Unknown App Store size preset/);
    expect(() =>
      parseAppStorePlanYaml('sizes: [__proto__]\nshots:\n  - id: s1\n    headline: Hi\n')
    ).toThrow(/Unknown App Store size preset/);

    // Prototype keys in background presets return safe theme (not Object.prototype functions)
    const ctorTheme = resolveBackgroundTheme('constructor');
    expect(Array.isArray(ctorTheme.colors)).toBe(true);
    expect(typeof ctorTheme.textColor).toBe('string');

    // shot.source path traversal & symlink escape outside baseDir rejected
    const baseDir = makeTempDir('op-media-base-');
    const outsideDir = makeTempDir('op-media-outside-');
    const outDir = makeTempDir('op-media-out-');
    const outsidePng = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(outsidePng, new Uint8Array([137, 80, 78, 71]));
    const symPng = path.join(baseDir, 'link.png');
    fs.symlinkSync(outsidePng, symPng);

    await expect(
      runAppStoreScreenshotPlan(
        {
          appName: 'SecTest',
          sizes: ['android-phone'],
          shots: [{ id: 'trav', headline: 'Hi', source: path.relative(baseDir, outsidePng) }],
        },
        { outDir, baseDir, captureOnly: true }
      )
    ).rejects.toThrow(/resolves outside baseDir/);

    await expect(
      runAppStoreScreenshotPlan(
        {
          appName: 'SecTest',
          sizes: ['android-phone'],
          shots: [{ id: 'sym', headline: 'Hi', source: 'link.png' }],
        },
        { outDir, baseDir, captureOnly: true }
      )
    ).rejects.toThrow(/resolves outside baseDir/);
  });

  test('P1-7: independent edge clamping does not shift right/bottom edge and out-of-bounds crop throws', async () => {
    const scene = buildTestScene(0);
    // header-banner is at x=16, y=16, width=208, height=64 in 240x360 viewport.
    // With padding=30: left clamps 16-30 -> 0, right clamps 16+208+30 -> 240 (NOT 0 + 208 + 60 = 268!).
    // Top clamps 16-30 -> 0, bottom is 16+64+30 = 110 (NOT 0 + 64 + 60 = 124!).
    const padded = await captureCroppedScreenshot(scene, {
      id: 'header-banner',
      padding: 30,
      width: 240,
      height: 360,
      scale: 1,
    });
    expect(padded.logicalRect).toEqual({ x: 0, y: 0, width: 240, height: 110 });
    expect(padded.width).toBe(240);
    expect(padded.height).toBe(110);

    // Completely out-of-bounds crop throws instead of returning a silent 1x1 pixel
    await expect(
      captureCroppedScreenshot(scene, {
        area: '500,500,40,40',
        width: 240,
        height: 360,
        scale: 1,
      })
    ).rejects.toThrow(/outside image bounds/);
  });

  test('P1-8: parseAppStorePlanYaml supports 0/2/4-space shot indentation, sub-lists, and quoted commas in inline arrays', () => {
    const fourSpaceYaml = `
appName: "FourSpaceApp"
shots:
    - id: shot-a
      headline: "First"
      background: ["#112233", "#445566"]
      sizes:
          - iphone-6-9
          - android-phone
    - id: shot-b
      headline: "Second"
      background: ["rgb(1, 2, 3)", "#FFFFFF"]
`;
    const parsed4 = parseAppStorePlanYaml(fourSpaceYaml);
    expect(parsed4.shots.length).toBe(2);
    expect(parsed4.shots[0]?.sizes).toEqual(['iphone-6-9', 'android-phone']);
    expect(parsed4.shots[1]?.background).toEqual(['rgb(1, 2, 3)', '#FFFFFF']);

    const zeroSpaceYaml = `
appName: "ZeroSpaceApp"
sizes:
- android-phone
shots:
- id: z1
  headline: "Zero"
  sizes:
  - iphone-6-1
- id: z2
  headline: "Two"
`;
    const parsed0 = parseAppStorePlanYaml(zeroSpaceYaml);
    expect(parsed0.sizes).toEqual(['android-phone']);
    expect(parsed0.shots.map((s) => s.id)).toEqual(['z1', 'z2']);
    expect(parsed0.shots[0]?.sizes).toEqual(['iphone-6-1']);
  });
});

describe('loadFramesFromSource linear forward replay parity & scale', () => {
  test('matches GoLiveResumer.scrubToIndex frame-for-frame across keyframes, deltas, and missing initial keyframe', () => {
    const recorder = new SceneRecorder({ appName: 'parity-test', keyframeInterval: 4 });
    for (let step = 0; step < 14; step++) {
      const scene = buildTestScene(step);
      recorder.recordCommit({
        frameNumber: step + 1,
        displayTimestampMs: step * 16.667,
        sceneHash: `hash-${step}`,
        scene,
      });
    }

    const recording = recorder.toRecording();
    const resumer = new GoLiveResumer(recording);
    const { frames } = loadFramesFromSource(recording);

    expect(frames.length).toBe(recording.commits.length);
    for (let i = 0; i < recording.commits.length; i++) {
      const expected = resumer.scrubToIndex(i);
      expect(frames[i]!.timestampMs).toBe(expected.timestampMs);
      expect(frames[i]!.scene).toEqual(expected.scene!);
    }

    // Corrupt / missing initial keyframe: skips null commits until first keyframe identically to scrubToIndex
    const corruptRecording = {
      ...recording,
      commits: recording.commits.slice(1, 7),
    };
    const corruptResumer = new GoLiveResumer(corruptRecording);
    const corruptLoaded = loadFramesFromSource(corruptRecording);
    const expectedNonNull = [];
    for (let i = 0; i < corruptRecording.commits.length; i++) {
      const s = corruptResumer.scrubToIndex(i);
      if (s.scene) expectedNonNull.push({ scene: s.scene, timestampMs: s.timestampMs });
    }
    expect(corruptLoaded.frames).toEqual(expectedNonNull);
  });

  test('replays 1,000 commits x 1,000 nodes (keyframeInterval=200) linearly with low heap', () => {
    const nodeCount = 1000;
    const commitCount = 1000;
    const recorder = new SceneRecorder({ appName: 'scale-test', keyframeInterval: 200 });

    const baseChildren = Array.from({ length: nodeCount }, (_, idx) => ({
      type: 'Text',
      testID: `item-${idx}`,
      text: `row-${idx}-0`,
      style: { fontSize: 14, color: '#ffffff' },
      modelRect: { x: 0, y: idx * 20, width: 200, height: 20 },
      presentationRect: { x: 0, y: idx * 20, width: 200, height: 20 },
      children: [],
    }));

    for (let i = 0; i < commitCount; i++) {
      const mutatedIdx = i % nodeCount;
      const children = baseChildren.slice();
      children[mutatedIdx] = {
        ...baseChildren[mutatedIdx]!,
        text: `row-${mutatedIdx}-${i}`,
      };
      recorder.recordCommit({
        frameNumber: i + 1,
        displayTimestampMs: i * 16.667,
        sceneHash: `h-${i}`,
        scene: {
          type: 'View',
          testID: 'root',
          modelRect: { x: 0, y: 0, width: 390, height: 844 },
          presentationRect: { x: 0, y: 0, width: 390, height: 844 },
          children,
        },
      });
    }

    const recording = recorder.toRecording();
    Bun.gc(true);
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const { frames } = loadFramesFromSource(recording);
    const elapsedMs = performance.now() - t0;
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    expect(frames.length).toBe(commitCount);
    // Spot-check frame 0, keyframe boundary 200, mid-group 555, and final frame 999
    expect((frames[0]!.scene as any).children[0].text).toBe('row-0-0');
    expect((frames[200]!.scene as any).children[200].text).toBe('row-200-200');
    expect((frames[555]!.scene as any).children[555].text).toBe('row-555-555');
    expect((frames[999]!.scene as any).children[999].text).toBe('row-999-999');
    // Structural sharing + single forward pass stays well under quadratic time/heap budgets
    expect(elapsedMs).toBeLessThan(500);
    expect(heapDeltaMb).toBeLessThan(120);
  });
});
