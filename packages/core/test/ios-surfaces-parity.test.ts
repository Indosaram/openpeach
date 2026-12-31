import { describe, expect, test } from 'bun:test';
import {
  buildDeviceChromeOverlay,
  buildDynamicIsland,
  buildIOSLaunchScreen,
  clearRegisteredSkiaFonts,
  computeLayout,
  EXTENDED_SYSTEM_FONT_ALIASES,
  findByTestId,
  getRegisteredSkiaFonts,
  getScopedSkiaFonts,
  onCustomFontRegistryChange,
  parseLaunchScreenFromInfoPlist,
  registerScopedSkiaFont,
  releaseScopedSkiaFonts,
  resolveExtendedSystemFontAlias,
} from '../src/index.ts';

describe('Epic 1.3: Dec 2026 iOS System Surfaces Parity', () => {
  test('buildDynamicIsland renders minimal, compact, and expanded Live Activity presentations', () => {
    const minimal = buildDynamicIsland({
      width: 402,
      liveActivity: {
        id: 'ride-1',
        mode: 'minimal',
        title: 'Uber arriving',
        leadingIcon: 'star.fill',
        accentColor: '#34C759',
      },
    });
    const minLayout = computeLayout(
      { type: 'View', style: { width: 402, height: 874 }, children: [minimal] },
      { x: 0, y: 0, width: 402, height: 874 }
    );
    expect(findByTestId(minLayout, 'dynamic-island-main-pill')).toBeTruthy();
    expect(findByTestId(minLayout, 'dynamic-island-minimal-badge')).toBeTruthy();

    const compact = buildDynamicIsland({
      width: 402,
      liveActivity: {
        id: 'ride-1',
        mode: 'compact',
        title: 'Uber arriving',
        leadingText: 'Uber',
        trailingText: '3 min',
      },
    });
    const compLayout = computeLayout(
      { type: 'View', style: { width: 402, height: 874 }, children: [compact] },
      { x: 0, y: 0, width: 402, height: 874 }
    );
    expect(findByTestId(compLayout, 'dynamic-island-compact-leading-text')?.text).toBe('Uber');
    expect(findByTestId(compLayout, 'dynamic-island-compact-trailing')?.text).toBe('3 min');

    const overlay = buildDeviceChromeOverlay({
      device: 'iphone-17-pro',
      liveActivity: {
        id: 'ride-1',
        mode: 'expanded',
        title: 'Driver 2 min away',
        subtitle: 'Silver Model 3 · 8ABC123',
        trailingText: '2m',
        progress: 0.72,
      },
    });
    const expLayout = computeLayout(
      { type: 'View', style: { width: 402, height: 874 }, children: overlay },
      { x: 0, y: 0, width: 402, height: 874 }
    );
    expect(findByTestId(expLayout, 'dynamic-island-expanded-title')?.text).toBe('Driver 2 min away');
    expect(findByTestId(expLayout, 'dynamic-island-expanded-subtitle')?.text).toBe('Silver Model 3 · 8ABC123');
    expect(findByTestId(expLayout, 'dynamic-island-expanded-progress-fill')).toBeTruthy();
  });

  test('parseLaunchScreenFromInfoPlist & buildIOSLaunchScreen extract and lay out native iOS launch screens', () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleDisplayName</key><string>PeachDemo</string>
  <key>UILaunchScreen</key>
  <dict>
    <key>UIColorName</key><string>#121316</string>
    <key>UIImageName</key><string>LaunchLogo</string>
    <key>UIImageRespectsSafeAreaInsets</key><true/>
    <key>UINavigationBar</key><dict/>
    <key>UITabBar</key><dict/>
  </dict>
</dict></plist>`;
    const spec = parseLaunchScreenFromInfoPlist(plist);
    expect(spec).toEqual({
      appName: 'PeachDemo',
      backgroundColorName: '#121316',
      imageName: 'LaunchLogo',
      imageRespectsSafeAreaInsets: true,
      showNavigationBar: true,
      showTabBar: true,
    });

    const node = buildIOSLaunchScreen({
      spec: spec!,
      device: 'iphone-17-pro',
      resolvedImageSrc: 'data:image/png;base64,AAAA',
    });
    const layout = computeLayout(node, { x: 0, y: 0, width: 402, height: 874 });
    expect(findByTestId(layout, 'ios-launch-screen')?.style?.backgroundColor).toBe('#121316');
    expect(findByTestId(layout, 'ios-launch-navbar')).toBeTruthy();
    expect(findByTestId(layout, 'ios-launch-tabbar')).toBeTruthy();
    expect(findByTestId(layout, 'ios-launch-image')).toBeTruthy();
  });

  test('registerScopedSkiaFont & releaseScopedSkiaFonts enforce lifetime-scoped private CGFont cleanup', () => {
    clearRegisteredSkiaFonts();
    const events: string[] = [];
    const unsub = onCustomFontRegistryChange((e) => events.push(`${e.type}:${e.family ?? ''}`));
    try {
      const dummyBytes = new Uint8Array(64);
      expect(registerScopedSkiaFont('launch-1', 'PrivateAppFontA', dummyBytes)).toBe(true);
      expect(registerScopedSkiaFont('launch-1', 'SharedPrivateFont', dummyBytes)).toBe(true);
      expect(registerScopedSkiaFont('launch-2', 'SharedPrivateFont', dummyBytes)).toBe(true);
      expect(getScopedSkiaFonts('launch-1').sort()).toEqual(['PrivateAppFontA', 'SharedPrivateFont']);

      // Releasing launch-1 removes PrivateAppFontA, keeps SharedPrivateFont still held by launch-2
      expect(releaseScopedSkiaFonts('launch-1')).toBe(1);
      expect(getRegisteredSkiaFonts()).not.toContain('PrivateAppFontA');
      expect(getRegisteredSkiaFonts()).toContain('SharedPrivateFont');

      // Releasing launch-2 removes SharedPrivateFont
      expect(releaseScopedSkiaFonts('launch-2')).toBe(1);
      expect(getRegisteredSkiaFonts()).not.toContain('SharedPrivateFont');
      expect(events).toContain('unregister:PrivateAppFontA');
      expect(events).toContain('unregister:SharedPrivateFont');
    } finally {
      unsub();
      clearRegisteredSkiaFonts();
    }
  });

  test('resolveExtendedSystemFontAlias maps American Typewriter, Noteworthy, and Times New Roman Bold/Italic', () => {
    expect(Object.keys(EXTENDED_SYSTEM_FONT_ALIASES).length).toBeGreaterThanOrEqual(10);
    expect(resolveExtendedSystemFontAlias('American Typewriter')?.canonicalFamily).toBe('American Typewriter');
    expect(resolveExtendedSystemFontAlias('Noteworthy-Bold')?.weight).toBe(700);
    const tnrBi = resolveExtendedSystemFontAlias('TimesNewRomanPS-BoldItalicMT');
    expect(tnrBi?.canonicalFamily).toBe('Times New Roman');
    expect(tnrBi?.weight).toBe(700);
    expect(tnrBi?.italic).toBe(true);
  });
});
