import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEVICE_PRESETS,
  VALID_DEVICE_PRESET_IDS,
  UnknownDevicePresetError,
  resolveDevicePreset,
  listDevicePresets,
  buildDeviceChromeOverlay,
  buildIOSStatusBar,
  buildIOSTabBar,
  IOS_TAB_BAR_HEIGHT,
  FrameLoop,
  computeLayout,
  renderSceneWithSkia,
  decodePngToRgba,
  installSkiaTextMeasurer,
  setTextMeasurer,
  type DevicePreset,
  type DevicePresetId,
  type SceneNodeInput,
} from '../src/index.ts';

afterAll(() => {
  setTextMeasurer(null);
});
import {
  IOS_CHROME_MEASUREMENT_RUNTIME,
  IOS_CHROME_MEASUREMENTS,
  IPHONE_12_PRO_DEVICE_MEASUREMENT,
  GALAXY_NOTE20_DEVICE_MEASUREMENT,
} from '../src/device-presets.ts';
import { DEVICE_PROFILES } from '../src/frameloop.ts';
import {
  OP_SCREEN_METRICS,
  OP_STYLE,
  screenMetricsFromDevicePreset,
  writeScreenMetrics,
} from '../src/scene-commit-format.ts';
import { buildDeviceStatusBar, buildDynamicIsland, buildHomeIndicator } from '../src/ios-chrome.ts';
import { createBrowserC1ShowcaseRuntime } from '../../web/src/browser-runtime.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

function buildDeviceShowcaseScene(preset: DevicePreset): SceneNodeInput {
  const { width, height, safeArea } = preset;
  const isAndroid = preset.os === 'android';
  const isIPad = preset.os === 'ipados';
  const bg = isAndroid ? '#F5F7F2' : '#F2F2F7';
  const cardBg = '#FFFFFF';
  const accent = isAndroid ? '#386A20' : '#007AFF';
  const accentSoft = isAndroid ? '#E1F1D6' : '#E5F1FF';
  const borderColor = isAndroid ? '#DDE5D7' : '#E5E5EA';
  const titleColor = '#1C1C1E';
  const mutedColor = '#636366';

  const contentHeight = height - safeArea.top - safeArea.bottom;

  const featureCards: Array<{ title: string; subtitle: string; badge: string }> = [
    {
      title: 'Viewport & Density',
      subtitle: `${preset.width} × ${preset.height} pt @${preset.scale}x (${preset.physicalWidth} × ${preset.physicalHeight} px)`,
      badge: `${preset.scale}x`,
    },
    {
      title: 'Safe Area Insets',
      subtitle: `Top ${safeArea.top}pt · Bottom ${safeArea.bottom}pt · Left ${safeArea.left}pt · Right ${safeArea.right}pt`,
      badge: preset.os.toUpperCase(),
    },
    {
      title: 'System Chrome',
      subtitle:
        preset.id === 'iphone-17-pro'
          ? 'Dynamic Island + iOS 27.2 Status Bar + Home Indicator'
          : preset.id === 'ipad-pro-11'
            ? 'iPadOS 27.2 Status Bar + Split-Width Viewport + Home Indicator'
            : 'Punch-Hole Camera + Android 15 Material Status & Gesture Bar',
      badge: preset.formFactor,
    },
  ];

  const renderCards = (cardWidth: number): SceneNodeInput[] =>
    featureCards.map((item, idx) => ({
      type: 'View',
      testID: `device-card-${idx}`,
      style: {
        width: cardWidth,
        padding: 16,
        borderRadius: isAndroid ? 18 : 14,
        backgroundColor: cardBg,
        borderColor,
        borderWidth: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
      },
      children: [
        {
          type: 'View',
          style: {
            width: cardWidth - 116,
            flexDirection: 'column',
            gap: 4,
          },
          children: [
            {
              type: 'Text',
              text: item.title,
              style: {
                fontFamily: 'SF Pro Text',
                fontSize: 16,
                fontWeight: '600',
                color: titleColor,
              },
            },
            {
              type: 'Text',
              text: item.subtitle,
              style: {
                fontFamily: 'SF Pro Text',
                fontSize: 13,
                fontWeight: '400',
                color: mutedColor,
              },
            },
          ],
        },
        {
          type: 'View',
          style: {
            width: 76,
            height: 28,
            borderRadius: 14,
            backgroundColor: accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
          },
          children: [
            {
              type: 'Text',
              text: item.badge,
              style: {
                fontFamily: 'SF Pro Text',
                fontSize: 12,
                fontWeight: '600',
                color: accent,
                textAlign: 'center',
              },
            },
          ],
        },
      ],
    }));

  const bodyNode: SceneNodeInput = isIPad
    ? {
        type: 'View',
        testID: 'ipad-split-viewport',
        style: {
          width,
          height: contentHeight,
          flexDirection: 'row',
        },
        children: [
          {
            type: 'View',
            testID: 'ipad-split-sidebar',
            style: {
              width: preset.splitView.sidebarWidth,
              height: contentHeight,
              backgroundColor: '#EAEAF0',
              borderColor: '#D1D1D6',
              borderWidth: 1,
              padding: 20,
              flexDirection: 'column',
              gap: 12,
            },
            children: [
              {
                type: 'Text',
                text: 'OpenPeach Devices',
                style: {
                  fontFamily: 'SF Pro Display',
                  fontSize: 22,
                  fontWeight: '700',
                  color: titleColor,
                },
              },
              ...(['iPhone 17 Pro', 'iPad Pro 11"', 'Android Pixel 9'] as const).map(
                (label, idx): SceneNodeInput => ({
                  type: 'View',
                  testID: `ipad-sidebar-item-${idx}`,
                  style: {
                    width: preset.splitView.sidebarWidth - 40,
                    height: 44,
                    borderRadius: 10,
                    backgroundColor: idx === 1 ? '#007AFF' : '#FFFFFF',
                    paddingHorizontal: 14,
                    justifyContent: 'center',
                  },
                  children: [
                    {
                      type: 'Text',
                      text: label,
                      style: {
                        fontFamily: 'SF Pro Text',
                        fontSize: 15,
                        fontWeight: idx === 1 ? '600' : '500',
                        color: idx === 1 ? '#FFFFFF' : titleColor,
                      },
                    },
                  ],
                })
              ),
            ],
          },
          {
            type: 'View',
            testID: 'ipad-split-detail',
            style: {
              width: preset.splitView.detailWidth,
              height: contentHeight,
              padding: 28,
              flexDirection: 'column',
              gap: 16,
            },
            children: [
              {
                type: 'Text',
                text: preset.name,
                style: {
                  fontFamily: 'SF Pro Display',
                  fontSize: 30,
                  fontWeight: '700',
                  color: titleColor,
                },
              },
              {
                type: 'Text',
                text: `Split-Width Detail Pane (${preset.splitView.sidebarWidth}pt + ${preset.splitView.detailWidth}pt = ${preset.width}pt)`,
                style: {
                  fontFamily: 'SF Pro Text',
                  fontSize: 15,
                  fontWeight: '400',
                  color: mutedColor,
                },
              },
              ...renderCards(preset.splitView.detailWidth - 56),
            ],
          },
        ],
      }
    : {
        type: 'View',
        testID: 'phone-content-column',
        style: {
          width,
          height: contentHeight,
          paddingHorizontal: 18,
          paddingTop: 14,
          flexDirection: 'column',
          gap: 14,
        },
        children: [
          {
            type: 'View',
            testID: 'device-header-card',
            style: {
              width: width - 36,
              padding: 18,
              borderRadius: isAndroid ? 24 : 18,
              backgroundColor: accent,
              flexDirection: 'column',
              gap: 6,
            },
            children: [
              {
                type: 'Text',
                text: preset.name,
                style: {
                  fontFamily: 'SF Pro Display',
                  fontSize: 26,
                  fontWeight: '700',
                  color: '#FFFFFF',
                },
              },
              {
                type: 'Text',
                text: `${preset.os.toUpperCase()} ${preset.osVersion} · ${preset.width}×${preset.height} @${preset.scale}x`,
                style: {
                  fontFamily: 'SF Pro Text',
                  fontSize: 14,
                  fontWeight: '500',
                  color: 'rgba(255, 255, 255, 0.9)',
                },
              },
            ],
          },
          ...renderCards(width - 36),
        ],
      };

  const tabBarNode: SceneNodeInput | null =
    preset.id === 'iphone-17-pro'
      ? buildIOSTabBar({
          width,
          activeTabId: 'devices',
          tabs: [
            { id: 'devices', title: 'Devices', systemImage: 'square.grid.2x2.fill' },
            { id: 'explore', title: 'Explore', systemImage: 'house.fill' },
            { id: 'settings', title: 'Settings', systemImage: 'gearshape.fill' },
          ],
        })
      : null;

  return {
    type: 'View',
    testID: `device-showcase-${preset.id}`,
    style: {
      width,
      height,
      backgroundColor: bg,
      flexDirection: 'column',
    },
    children: [
      {
        type: 'View',
        testID: 'device-safe-area-top',
        style: { width, height: safeArea.top },
      },
      {
        type: 'View',
        testID: 'device-content-shell',
        style: {
          width,
          height: tabBarNode ? contentHeight - IOS_TAB_BAR_HEIGHT + safeArea.bottom : contentHeight,
          overflow: 'hidden',
        },
        children: [bodyNode],
      },
      ...(tabBarNode ? [tabBarNode] : []),
      ...buildDeviceChromeOverlay({
        device: preset,
        width,
        height,
        style: 'dark',
        includeCutout: true,
        includeHomeIndicator: true,
      }),
    ],
  };
}

describe('Todo 18 — Multi-Device Presets & Chrome', () => {
  test('calibrated presets define exact dimensions, densities, cutouts, and safe areas', () => {
    const presets = listDevicePresets();
    expect(presets.map((p) => p.id)).toEqual([...VALID_DEVICE_PRESET_IDS]);
    expect(presets.slice(0, 7).map((p) => p.id)).toEqual([
      'iphone-17-pro',
      'iphone-12-pro',
      'ipad-pro-11',
      'pixel-9',
      'galaxy-note20',
      'macos-desktop',
      'windows-desktop',
    ]);

    const iphone = resolveDevicePreset('iphone-17-pro');
    expect(iphone.width).toBe(402);
    expect(iphone.height).toBe(874);
    expect(iphone.scale).toBe(3);
    expect(iphone.physicalWidth).toBe(1206);
    expect(iphone.physicalHeight).toBe(2622);
    expect(iphone.cutout.kind).toBe('dynamic-island');
    expect(iphone.cornerRadius).toBe(62);
    expect(iphone.statusBarHeight).toBe(54);
    expect(iphone.safeArea).toEqual({ top: 62, bottom: 34, left: 0, right: 0 });
    expect(iphone.safeAreaLandscape).toEqual({ top: 0, bottom: 20, left: 62, right: 62 });

    const iphone12Pro = resolveDevicePreset('iphone-12-pro');
    expect(iphone12Pro.os).toBe('ios');
    expect(iphone12Pro.osVersion).toBe('26.6');
    expect(iphone12Pro.modelName).toBe('iPhone 12 Pro');
    expect(iphone12Pro.width).toBe(390);
    expect(iphone12Pro.height).toBe(844);
    expect(iphone12Pro.scale).toBe(3);
    expect(iphone12Pro.physicalWidth).toBe(1170);
    expect(iphone12Pro.physicalHeight).toBe(2532);
    expect(iphone12Pro.fps).toBe(60);
    expect(iphone12Pro.cornerRadius).toBe(47);
    expect(iphone12Pro.statusBarHeight).toBe(47);
    expect(iphone12Pro.homeIndicatorHeight).toBe(34);
    expect(iphone12Pro.safeArea).toEqual({ top: 47, bottom: 34, left: 0, right: 0 });
    expect(iphone12Pro.safeAreaLandscape).toEqual({ top: 0, bottom: 20, left: 47, right: 47 });
    expect(iphone12Pro.cutout).toEqual({
      kind: 'notch',
      left: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.rectPx.left / 3,
      width: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.rectPx.width / 3,
      height: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.rectPx.height / 3,
      top: 0,
      borderRadius: IPHONE_12_PRO_DEVICE_MEASUREMENT.notch.bottomCornerRadiusPx / 3,
    });
    expect(iphone12Pro.homeIndicator).toEqual(iphone.homeIndicator);
    expect(DEVICE_PROFILES['iphone-12-pro']).toMatchObject({
      id: 'iphone-12-pro',
      width: 390,
      height: 844,
      scale: 3,
      physicalWidth: 1170,
      physicalHeight: 2532,
      fps: 60,
      safeArea: { top: 47, bottom: 34, left: 0, right: 0 },
    });

    const ipad = resolveDevicePreset('ipad-pro-11');
    expect(ipad.width).toBe(834);
    expect(ipad.height).toBe(1210);
    expect(ipad.scale).toBe(2);
    expect(ipad.physicalWidth).toBe(1668);
    expect(ipad.physicalHeight).toBe(2420);
    expect(ipad.cornerRadius).toBe(30);
    expect(ipad.statusBarHeight).toBe(32);
    expect(ipad.cutout.kind).toBe('none');
    expect(ipad.splitView.supported).toBe(true);
    expect(ipad.splitView.sidebarWidth + ipad.splitView.detailWidth).toBe(834);
    expect(ipad.safeArea).toEqual({ top: 32, bottom: 20, left: 0, right: 0 });
    expect(ipad.safeAreaLandscape).toEqual({ top: 32, bottom: 20, left: 0, right: 0 });

    const pixel = resolveDevicePreset('pixel-9');
    expect(pixel.width).toBe(1080 / 2.625);
    expect(pixel.height).toBe(2424 / 2.625);
    expect(pixel.scale).toBe(2.625);
    expect(pixel.physicalWidth).toBe(1080);
    expect(pixel.physicalHeight).toBe(2424);
    expect(pixel.cornerRadius).toBe(132 / 2.625);
    expect(pixel.cutout).toEqual({
      kind: 'punch-hole',
      left: 497.5 / 2.625,
      width: 84 / 2.625,
      height: 84 / 2.625,
      top: 44.5 / 2.625,
      borderRadius: 42 / 2.625,
    });
    expect(pixel.cutout.kind).toBe('punch-hole');
    expect(pixel.homeIndicator.kind).toBe('android-gesture-bar');
    expect(pixel.statusBarHeight).toBe(173 / 2.625);
    expect(pixel.safeArea).toEqual({ top: 173 / 2.625, bottom: 24, left: 0, right: 0 });
    expect(pixel.safeAreaLandscape).toEqual({ top: 24, bottom: 24, left: 173 / 2.625, right: 0 });

    const note20 = resolveDevicePreset('galaxy-note20');
    expect(note20.os).toBe('android');
    expect(note20.osVersion).toBe('13');
    expect(note20.brand).toBe('samsung');
    expect(note20.manufacturer).toBe('samsung');
    expect(note20.modelName).toBe('SM-N981N');
    expect(note20.scale).toBe(450 / 160);
    expect(note20.physicalWidth).toBe(1080);
    expect(note20.physicalHeight).toBe(2400);
    expect(note20.width).toBe(1080 / 2.8125);
    expect(note20.height).toBe(2400 / 2.8125);
    expect(note20.fps).toBe(GALAXY_NOTE20_DEVICE_MEASUREMENT.fps);
    expect(note20.cornerRadius).toBe(25 / 2.8125);
    expect(note20.statusBarHeight).toBe(92 / 2.8125);
    expect(note20.homeIndicatorHeight).toBe(135 / 2.8125);
    expect(note20.safeArea).toEqual({ top: 92 / 2.8125, bottom: 135 / 2.8125, left: 0, right: 0 });
    expect(note20.safeAreaLandscape).toEqual({
      top: 68 / 2.8125,
      bottom: 0,
      left: 92 / 2.8125,
      right: 135 / 2.8125,
    });
    expect(note20.cutout).toEqual({
      kind: 'punch-hole',
      left: 503 / 2.8125,
      width: 74 / 2.8125,
      height: 92 / 2.8125,
      top: 0,
      borderRadius: 37 / 2.8125,
    });
    expect(note20.homeIndicator.kind).toBe('none');
    expect(DEVICE_PROFILES['galaxy-note20']).toMatchObject({
      id: 'galaxy-note20',
      width: 384,
      height: 2400 / 2.8125,
      scale: 2.8125,
      physicalWidth: 1080,
      physicalHeight: 2400,
      safeArea: { top: 92 / 2.8125, bottom: 48, left: 0, right: 0 },
    });

    // Default resolveDevicePreset() returns iphone-17-pro
    expect(resolveDevicePreset().id).toBe('iphone-17-pro');

    // Existing iPhone 17 Pro buildIOSStatusBar keeps exact 402x54 layout
    const legacyStatus = buildIOSStatusBar();
    expect(legacyStatus.testID).toBe('ios-status-bar');
    expect(legacyStatus.style?.width).toBe(402);
    expect(legacyStatus.style?.height).toBe(54);
  });

  test('iOS Dynamic Island and home indicator come from the recorded iOS 27.2 simulator measurements', () => {
    expect(IOS_CHROME_MEASUREMENT_RUNTIME).toEqual({
      runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2',
      build: '24B8117',
      measuredOn: '2026-12-17',
    });

    const iphoneM = IOS_CHROME_MEASUREMENTS['iphone-17-pro'];
    expect(iphoneM.dynamicIsland).toEqual({
      source: 'UIScreen._exclusionArea',
      rectPx: { left: 415, top: 42, width: 375, height: 110 },
      drawnSizeSource: 'SBUISystemApertureLayoutMetrics._inertSize',
      drawnSizePt: { width: 376 / 3, height: 110 / 3 },
      cornerRadiusSource: 'SBUISystemApertureLayoutMetrics.minimumContinuousCornerRadius',
      cornerRadiusPx: 55,
      cornerCurve: 'continuous',
    });
    const iphone = resolveDevicePreset('iphone-17-pro');
    expect(iphone.cutout).toEqual({
      kind: 'dynamic-island',
      left: 415 / 3,
      top: 14,
      width: 376 / 3,
      height: 110 / 3,
      borderRadius: 55 / 3,
    });
    // The drawn island (376 px) is centred on the panel: 415 px on each side.
    expect(iphone.physicalWidth - 415 - 376).toBe(415);

    expect(iphoneM.homeIndicator.source).toBe('MTLumaDodgePillSettings+MTLumaDodgePillView');
    expect(iphone.homeIndicator).toEqual({
      kind: 'ios-home-indicator',
      width: 144,
      height: 5,
      bottom: 8,
      borderRadius: 2.5,
      onLightContent: { color: '#000000', opacity: (255 - 102) / 255 },
      onDarkContent: { color: '#FFFFFF', opacity: 153 / 255 },
    });

    const ipadM = IOS_CHROME_MEASUREMENTS['ipad-pro-11'];
    expect(ipadM.dynamicIsland).toBeNull();
    const ipad = resolveDevicePreset('ipad-pro-11');
    expect(ipad.homeIndicator).toEqual({
      kind: 'ios-home-indicator',
      width: 273,
      height: 5.5,
      bottom: 7.5,
      borderRadius: 2.75,
      onLightContent: { color: '#000000', opacity: (255 - 100) / 255 },
      onDarkContent: { color: '#FFFFFF', opacity: 155 / 255 },
    });

    // The settings-derived geometry matches the pill rendered at device scale.
    for (const id of ['iphone-17-pro', 'ipad-pro-11'] as const) {
      const m = IOS_CHROME_MEASUREMENTS[id];
      const preset = resolveDevicePreset(id);
      const rect = m.homeIndicator.renderedRectPx;
      expect(m.scale).toBe(preset.scale);
      expect(rect.width / m.scale).toBe(preset.homeIndicator.width);
      expect(rect.height / m.scale).toBe(preset.homeIndicator.height);
      expect(rect.left / m.scale).toBe((preset.width - preset.homeIndicator.width) / 2);
      expect(preset.physicalHeight - rect.top - rect.height).toBe(
        preset.homeIndicator.bottom * m.scale
      );
    }
  });

  test('chrome builders draw the measured island and home-indicator tints', () => {
    const island = buildDynamicIsland();
    expect(island.style).toMatchObject({
      left: 415 / 3,
      top: 14,
      width: 376 / 3,
      height: 110 / 3,
      borderRadius: 55 / 3,
      backgroundColor: '#000000',
    });
    expect(island.children).toBeUndefined();
    expect(buildDynamicIsland({ width: 412 }).style?.left).toBe(415 / 3 + 5);

    const onLight = buildHomeIndicator({ device: 'iphone-17-pro', style: 'dark' });
    expect(onLight.style?.backgroundColor).toBe(`rgba(0, 0, 0, ${(255 - 102) / 255})`);
    expect(onLight.style?.top).toBe(874 - 8 - 5);
    const onDark = buildHomeIndicator({ device: 'ipad-pro-11', style: 'light' });
    expect(onDark.style?.backgroundColor).toBe(`rgba(255, 255, 255, ${155 / 255})`);
    expect(onDark.style?.width).toBe(273);
  });

  test('Pixel 9 gesture handle uses AOSP SystemUI geometry and ARGB handle colours', () => {
    // colors.xml: navigation_bar_home_handle_dark_color #99000000, _light_color #EBffffff.
    const onLight = buildHomeIndicator({ device: 'pixel-9', style: 'dark' });
    expect(onLight.style?.backgroundColor).toBe(`rgba(0, 0, 0, ${0x99 / 0xff})`);
    const onDark = buildHomeIndicator({ device: 'pixel-9', style: 'light' });
    expect(onDark.style?.backgroundColor).toBe(`rgba(255, 255, 255, ${0xeb / 0xff})`);
    // dimens.xml: navigation_home_handle_width 108dp, navigation_handle_radius 2dp, _bottom 10dp.
    expect(onDark.style).toMatchObject({ width: 108, height: 4, borderRadius: 2 });
    expect(onDark.style?.top).toBe(DEVICE_PRESETS['pixel-9'].height - 10 - 4);
  });

  test('resolveDevicePreset throws actionable error listing valid preset IDs for unknown device', () => {
    expect(() => resolveDevicePreset('nokia-3310')).toThrow(UnknownDevicePresetError);
    try {
      resolveDevicePreset('nokia-3310');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toContain('nokia-3310');
      for (const validId of VALID_DEVICE_PRESET_IDS) {
        expect(msg).toContain(validId);
      }
    }
  });

  test('switching iphone-17-pro -> ipad-pro-11 -> pixel-9 updates FrameLoop, safe areas, and renders distinct verified PNGs', async () => {
    await installSkiaTextMeasurer();
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

    let activePreset: DevicePreset = DEVICE_PRESETS['iphone-17-pro'];
    const loop = new FrameLoop({
      renderRoot: () => buildDeviceShowcaseScene(activePreset),
      profile: 'iphone-17-pro',
    });

    const sequence: DevicePresetId[] = ['iphone-17-pro', 'ipad-pro-11', 'pixel-9'];
    const renderedPngs = new Map<DevicePresetId, Uint8Array>();

    for (const presetId of sequence) {
      activePreset = resolveDevicePreset(presetId);
      const snap = loop.setDeviceProfile(presetId);

      expect(loop.profile.width).toBe(activePreset.width);
      expect(loop.profile.height).toBe(activePreset.height);
      expect(loop.profile.scale).toBe(activePreset.scale);
      expect(loop.profile.safeArea).toEqual(activePreset.safeArea);
      // Scene rects are rounded to 0.01pt; Pixel 9 dp sizes (1080 / 2.625) are fractional.
      expect(snap.scene.modelRect.width).toBeCloseTo(activePreset.width, 2);
      expect(snap.scene.modelRect.height).toBeCloseTo(activePreset.height, 2);

      const rendered = await renderSceneWithSkia(snap.scene, {
        device: presetId,
        backgroundColor: '#FFFFFF',
      });

      expect(rendered.width).toBe(activePreset.physicalWidth);
      expect(rendered.height).toBe(activePreset.physicalHeight);
      expect(rendered.scale).toBe(activePreset.scale);

      // Verify valid PNG magic header & decodable RGBA
      expect(rendered.png[0]).toBe(0x89);
      expect(rendered.png[1]).toBe(0x50);
      expect(rendered.png[2]).toBe(0x4e);
      expect(rendered.png[3]).toBe(0x47);
      const decoded = await decodePngToRgba(rendered.png);
      expect(decoded.width).toBe(activePreset.physicalWidth);
      expect(decoded.height).toBe(activePreset.physicalHeight);
      expect(decoded.rgba.length).toBe(activePreset.physicalWidth * activePreset.physicalHeight * 4);

      const outPath = path.join(EVIDENCE_DIR, `device-${presetId}.png`);
      fs.writeFileSync(outPath, rendered.png);
      expect(fs.existsSync(outPath)).toBe(true);
      renderedPngs.set(presetId, rendered.png);
    }

    // All three rendered PNGs must be distinct
    const iphonePng = renderedPngs.get('iphone-17-pro')!;
    const ipadPng = renderedPngs.get('ipad-pro-11')!;
    const pixelPng = renderedPngs.get('pixel-9')!;
    expect(Buffer.compare(Buffer.from(iphonePng), Buffer.from(ipadPng))).not.toBe(0);
    expect(Buffer.compare(Buffer.from(iphonePng), Buffer.from(pixelPng))).not.toBe(0);
    expect(Buffer.compare(Buffer.from(ipadPng), Buffer.from(pixelPng))).not.toBe(0);
  });

  test('browser runtime setDevice() re-computes layout, safe-area insets, and dimensions in real time', async () => {
    const rt = await createBrowserC1ShowcaseRuntime({ device: 'iphone-17-pro' });
    const initial = rt.render();
    expect(initial.scene.modelRect.width).toBe(402);
    expect(initial.scene.modelRect.height).toBe(874);
    expect(rt.getState().device).toBe('iphone-17-pro');
    expect(rt.getState().safeArea).toEqual({ top: 62, bottom: 34, left: 0, right: 0 });

    const ipadRes = rt.setDevice('ipad-pro-11');
    expect(ipadRes.scene.modelRect.width).toBe(834);
    expect(ipadRes.scene.modelRect.height).toBe(1210);
    expect(rt.getState().device).toBe('ipad-pro-11');
    expect(rt.getState().safeArea).toEqual({ top: 32, bottom: 20, left: 0, right: 0 });

    const pixelRes = rt.setDevice('pixel-9');
    expect(pixelRes.scene.modelRect.width).toBeCloseTo(1080 / 2.625, 2);
    expect(pixelRes.scene.modelRect.height).toBeCloseTo(2424 / 2.625, 2);
    expect(rt.getState().device).toBe('pixel-9');
    expect(rt.getState().safeArea).toEqual({ top: 173 / 2.625, bottom: 24, left: 0, right: 0 });
  });

  test('CLI --device flag accepts valid presets and exits non-zero listing valid presets for unknown device', () => {
    // Failure path: unknown --device exits non-zero and lists valid presets
    const badProc = Bun.spawnSync(['bun', CLI_ENTRY, 'inspect', '--device', 'galaxy-fold-99'], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const badStderr = Buffer.from(badProc.stderr).toString('utf8');
    expect(badProc.exitCode).not.toBe(0);
    expect(badStderr).toContain('galaxy-fold-99');
    expect(badStderr).toContain('iphone-17-pro');
    expect(badStderr).toContain('ipad-pro-11');
    expect(badStderr).toContain('pixel-9');

    // Happy path: valid --device preset works on CLI test & inspect
    const okProc = Bun.spawnSync(['bun', CLI_ENTRY, 'test', '--device', 'pixel-9'], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const okStdout = Buffer.from(okProc.stdout).toString('utf8');
    expect(okProc.exitCode).toBe(0);
    expect(okStdout).toContain('PASS OpenPeach QA Flow');
    expect(okStdout).toContain('device=pixel-9');
  });
});

describe('Swift default device metrics', () => {
  test('UIScreen.main defaults in OpenPeachSDK match the default device preset', () => {
    const swift = fs.readFileSync(
      path.join(REPO_ROOT, 'swift/OpenPeachSDK/Sources/UIKit/UIScreen.swift'),
      'utf8'
    );
    const preset = resolveDevicePreset();
    const size = swift.match(/bounds: CGRect = CGRect\(x: 0, y: 0, width: ([\d.]+), height: ([\d.]+)\)/);
    const insets = swift.match(
      /safeAreaInsets: UIEdgeInsets = UIEdgeInsets\(top: ([\d.]+), left: ([\d.]+), bottom: ([\d.]+), right: ([\d.]+)\)/
    );
    expect(size?.slice(1).map(Number)).toEqual([preset.width, preset.height]);
    expect(insets?.slice(1).map(Number)).toEqual([
      preset.safeArea.top,
      preset.safeArea.left,
      preset.safeArea.bottom,
      preset.safeArea.right,
    ]);
  });
});

describe('Task 3 — 120Hz ProMotion Presets, op_screen_metrics & FrameLoop Pacing', () => {
  test('ProMotion presets use fps: 120 while non-ProMotion presets remain fps: 60 (no duplicate refreshRateHz)', () => {
    const iphone = resolveDevicePreset('iphone-17-pro');
    const ipad = resolveDevicePreset('ipad-pro-11');
    const pixel = resolveDevicePreset('pixel-9');

    expect(iphone.fps).toBe(120);
    expect(ipad.fps).toBe(120);
    expect(pixel.fps).toBe(60);
    expect(DEVICE_PROFILES['iphone-se']!.fps).toBe(60);

    // Ensure no split-brain refreshRateHz field was added
    expect('refreshRateHz' in iphone).toBe(false);
    expect('refreshRateHz' in ipad).toBe(false);
    expect('refreshRateHz' in pixel).toBe(false);
  });

  test('fps propagates cleanly through op_screen_metrics.maximum_frames_per_second', () => {
    for (const [id, expectedFps] of [
      ['iphone-17-pro', 120],
      ['iphone-12-pro', 60],
      ['ipad-pro-11', 120],
      ['pixel-9', 60],
    ] as const) {
      const preset = resolveDevicePreset(id);
      const metrics = screenMetricsFromDevicePreset(preset, {
        orientation: 'portrait',
        userInterfaceStyle: OP_STYLE.LIGHT,
      });
      expect(metrics.maximumFramesPerSecond).toBe(expectedFps);

      const dv = new DataView(new ArrayBuffer(OP_SCREEN_METRICS.SIZE));
      writeScreenMetrics(dv, 0, metrics);
      expect(dv.getUint32(OP_SCREEN_METRICS.OFFSET_MAXIMUM_FRAMES_PER_SECOND, true)).toBe(expectedFps);
    }
  });

  test('FrameLoop paces default and live ticks against active preset fps without 16.67ms assumptions', () => {
    const loop = new FrameLoop({
      renderRoot: (env) => ({
        type: 'View',
        testID: 'root',
        style: { width: env.width, height: env.height },
      }),
      profile: 'iphone-17-pro',
    });

    expect(loop.targetFps).toBe(120);
    expect(loop.frameDurationMs).toBeCloseTo(1000 / 120, 6);
    expect(loop.frameDurationSec).toBeCloseTo(1 / 120, 6);

    const f1 = loop.step();
    expect(f1.displayTimestampMs).toBeCloseTo(8.333, 3);
    expect(f1.missedFrames).toBe(0);

    // At 120fps (8.333ms budget), a 15ms tick exceeds 1.5x budget -> missedFrames increments
    const fStall120 = loop.step(15);
    expect(fStall120.missedFrames).toBe(1);

    // Switching to 60fps Pixel 9 updates frameDurationMs to 16.6667ms
    loop.setDeviceProfile('pixel-9');
    expect(loop.targetFps).toBe(60);
    expect(loop.frameDurationMs).toBeCloseTo(1000 / 60, 6);
    const beforeMissed = loop.missedFrames;
    const fWithin60 = loop.step(15);
    expect(fWithin60.missedFrames).toBe(beforeMissed);

    // stepLive paces against monotonic timestamps
    const live1 = loop.stepLive(1000);
    const live2 = loop.stepLive(1008.333);
    expect(live2.displayTimestampMs - live1.displayTimestampMs).toBeCloseTo(8.333, 3);
  });
});

describe('Desktop Window Device Presets (macos-desktop, windows-desktop)', () => {
  test('macos-desktop and windows-desktop define exact desktop dimensions, safe areas, and no mobile cutouts/home bars', () => {
    const mac = resolveDevicePreset('macos-desktop');
    expect(mac.os).toBe('macos');
    expect(mac.formFactor).toBe('desktop');
    expect(mac.width).toBe(1280);
    expect(mac.height).toBe(800);
    expect(mac.scale).toBe(2);
    expect(mac.physicalWidth).toBe(2560);
    expect(mac.physicalHeight).toBe(1600);
    expect(mac.fps).toBe(60);
    expect(mac.cornerRadius).toBe(10);
    expect(mac.statusBarHeight).toBe(28);
    expect(mac.homeIndicatorHeight).toBe(0);
    expect(mac.safeArea).toEqual({ top: 28, bottom: 0, left: 0, right: 0 });
    expect(mac.safeAreaLandscape).toEqual({ top: 28, bottom: 0, left: 0, right: 0 });
    expect(mac.cutout).toEqual({
      kind: 'none',
      left: 0,
      width: 0,
      height: 0,
      top: 0,
      borderRadius: 0,
    });
    expect(mac.homeIndicator).toEqual({
      kind: 'none',
      width: 0,
      height: 0,
      bottom: 0,
      borderRadius: 0,
    });

    const win = resolveDevicePreset('windows-desktop');
    expect(win.os).toBe('windows');
    expect(win.formFactor).toBe('desktop');
    expect(win.width).toBe(1280);
    expect(win.height).toBe(720);
    expect(win.scale).toBe(1);
    expect(win.physicalWidth).toBe(1280);
    expect(win.physicalHeight).toBe(720);
    expect(win.fps).toBe(60);
    expect(win.cornerRadius).toBe(8);
    expect(win.statusBarHeight).toBe(32);
    expect(win.homeIndicatorHeight).toBe(0);
    expect(win.safeArea).toEqual({ top: 32, bottom: 0, left: 0, right: 0 });
    expect(win.safeAreaLandscape).toEqual({ top: 32, bottom: 0, left: 0, right: 0 });
    expect(win.cutout).toEqual({
      kind: 'none',
      left: 0,
      width: 0,
      height: 0,
      top: 0,
      borderRadius: 0,
    });
    expect(win.homeIndicator).toEqual({
      kind: 'none',
      width: 0,
      height: 0,
      bottom: 0,
      borderRadius: 0,
    });
  });

  test('desktop presets return empty chrome overlay and guarded no-op status bar / home indicator nodes', () => {
    for (const id of ['macos-desktop', 'windows-desktop'] as const) {
      expect(buildDeviceChromeOverlay({ device: id })).toEqual([]);
      const statusBar = buildDeviceStatusBar({ device: id });
      expect(statusBar.testID).toBe('desktop-status-bar-none');
      expect(statusBar.style?.width).toBe(0);
      expect(statusBar.style?.height).toBe(0);

      const homeBar = buildHomeIndicator({ device: id });
      expect(homeBar.testID).toBe('desktop-home-indicator-none');
      expect(homeBar.style?.width).toBe(0);
      expect(homeBar.style?.height).toBe(0);
    }
  });

  test('FrameLoop supports macos-desktop and windows-desktop on construction and setDeviceProfile()', () => {
    const loop = new FrameLoop({
      renderRoot: (env) => ({
        type: 'View',
        testID: 'desktop-root',
        style: { width: env.width, height: env.height },
      }),
      profile: 'macos-desktop',
    });

    expect(loop.profile.id).toBe('macos-desktop');
    expect(loop.profile.width).toBe(1280);
    expect(loop.profile.height).toBe(800);
    expect(loop.profile.scale).toBe(2);
    expect(loop.profile.safeArea).toEqual({ top: 28, bottom: 0, left: 0, right: 0 });
    expect(loop.targetFps).toBe(60);
    expect(loop.scene?.modelRect.width).toBe(1280);
    expect(loop.scene?.modelRect.height).toBe(800);

    const winSnap = loop.setDeviceProfile('windows-desktop');
    expect(loop.profile.id).toBe('windows-desktop');
    expect(loop.profile.width).toBe(1280);
    expect(loop.profile.height).toBe(720);
    expect(loop.profile.scale).toBe(1);
    expect(loop.profile.safeArea).toEqual({ top: 32, bottom: 0, left: 0, right: 0 });
    expect(loop.targetFps).toBe(60);
    expect(winSnap.scene.modelRect.width).toBe(1280);
    expect(winSnap.scene.modelRect.height).toBe(720);

    const macSnap = loop.setDeviceProfile('macos-desktop');
    expect(loop.profile.id).toBe('macos-desktop');
    expect(macSnap.scene.modelRect.width).toBe(1280);
    expect(macSnap.scene.modelRect.height).toBe(800);
  });

  test('resolveDevicePreset rejects unknown desktop preset with UnknownDevicePresetError listing desktop presets', () => {
    expect(() => resolveDevicePreset('unknown-desktop')).toThrow(UnknownDevicePresetError);
    try {
      resolveDevicePreset('unknown-desktop');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toContain('unknown-desktop');
      expect(msg).toContain('macos-desktop');
      expect(msg).toContain('windows-desktop');
    }
  });
});
