import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import {
  buildIOSStatusBar,
  buildIOSTabBar,
  clampDynamicTypeScale,
  computeLayout,
  DARK_THEME_TOKENS,
  DEFAULT_DYNAMIC_TYPE_SCALE,
  DYNAMIC_TYPE_MAX_SCALE,
  DYNAMIC_TYPE_MIN_SCALE,
  findByTestId,
  getStatusBarStyleForColorScheme,
  getThemeTokens,
  installSkiaTextMeasurer,
  IOS_TAB_BAR_HEIGHT,
  LIGHT_THEME_TOKENS,
  measureTextWithSkia,
  normalizeThemeEnvironment,
  renderSceneWithSkia,
  resolveSemanticColor,
  scaleFontSize,
  type ColorScheme,
  type LayoutNode,
  type SceneNodeInput,
} from '../src/index.ts';
import {
  Appearance,
  createFabricRoot as createOpenPeachRoot,
  flushFabricSync as flushSync,
  getDynamicTypeScale,
  setColorScheme,
  setDynamicTypeScale,
  Text as RNText,
  useColorScheme,
  useDynamicTypeScale,
  View as RNView,
} from '../../react-native/src/index.ts';
import { createBrowserC1ShowcaseRuntime } from '../../web/src/browser-runtime.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');

function sampleRgbaPixel(
  rgba: Uint8Array,
  pixelWidth: number,
  x: number,
  y: number
): [number, number, number, number] {
  const idx = (y * pixelWidth + x) * 4;
  return [rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!, rgba[idx + 3]!];
}

function buildShowcaseScene(colorScheme: ColorScheme, dynamicTypeScale: number): SceneNodeInput {
  const theme = normalizeThemeEnvironment({ colorScheme, dynamicTypeScale });
  const tokens = getThemeTokens(theme.colorScheme);
  const width = 402;
  const height = 874;
  const cardWidth = width - 32;

  return {
    type: 'View',
    testID: 'theme-showcase-root',
    theme,
    style: {
      flexDirection: 'column',
      width,
      height,
      backgroundColor: 'systemGroupedBackground',
      overflow: 'hidden',
    },
    children: [
      buildIOSStatusBar({
        width,
        colorScheme: theme.colorScheme,
        time: '9:41',
      }),
      {
        type: 'View',
        testID: 'theme-header',
        style: {
          width,
          paddingLeft: 20,
          paddingRight: 20,
          paddingTop: 14,
          paddingBottom: 14,
          gap: 4,
        },
        children: [
          {
            type: 'Text',
            testID: 'theme-title',
            text: 'Display & Text',
            style: {
              width: width - 40,
              fontFamily: 'SF Pro',
              fontSize: 32,
              fontWeight: '700',
              lineHeight: 38,
              color: 'label',
            },
          },
          {
            type: 'Text',
            testID: 'theme-subtitle',
            text: `${theme.colorScheme === 'dark' ? 'Dark' : 'Light'} Appearance • Dynamic Type ${theme.dynamicTypeScale.toFixed(2)}x`,
            style: {
              width: width - 40,
              fontFamily: 'SF Pro Text',
              fontSize: 15,
              fontWeight: '500',
              lineHeight: 20,
              color: 'secondaryLabel',
            },
          },
        ],
      },
      {
        type: 'View',
        testID: 'theme-body',
        style: {
          flexDirection: 'column',
          width,
          paddingHorizontal: 16,
          gap: 16,
        },
        children: [
          {
            type: 'View',
            testID: 'theme-card-primary',
            style: {
              flexDirection: 'column',
              width: cardWidth,
              backgroundColor: 'secondarySystemGroupedBackground',
              borderRadius: 20,
              cornerCurve: 'continuous',
              padding: 18,
              gap: 12,
            },
            children: [
              {
                type: 'Text',
                testID: 'theme-card-heading',
                text: 'Semantic Tokens & Reflow',
                style: {
                  width: cardWidth - 36,
                  fontFamily: 'SF Pro',
                  fontSize: 19,
                  fontWeight: '600',
                  lineHeight: 24,
                  color: 'label',
                },
              },
              {
                type: 'Text',
                testID: 'theme-reflow-paragraph',
                text: 'OpenPeach adapts backgrounds, labels, separators, and system chrome to Dark Mode while scaling typography cleanly with automatic multi-line wrapping and zero clipping.',
                style: {
                  width: cardWidth - 36,
                  fontFamily: 'SF Pro Text',
                  fontSize: 15,
                  fontWeight: '400',
                  lineHeight: 21,
                  color: 'secondaryLabel',
                },
              },
              {
                type: 'View',
                testID: 'theme-card-separator',
                style: {
                  width: cardWidth - 36,
                  height: 1,
                  backgroundColor: 'separator',
                },
              },
              {
                type: 'View',
                testID: 'theme-token-row',
                style: {
                  flexDirection: 'row',
                  width: cardWidth - 36,
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                },
                children: [
                  {
                    type: 'Text',
                    testID: 'theme-token-label',
                    text: 'Primary Accent',
                    style: {
                      flex: 1,
                      fontFamily: 'SF Pro Text',
                      fontSize: 16,
                      fontWeight: '500',
                      lineHeight: 21,
                      color: 'label',
                    },
                  },
                  {
                    type: 'View',
                    testID: 'theme-accent-pill',
                    style: {
                      backgroundColor: 'systemBlue',
                      borderRadius: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 6,
                      alignItems: 'center',
                      justifyContent: 'center',
                    },
                    children: [
                      {
                        type: 'Text',
                        testID: 'theme-accent-pill-text',
                        text: tokens.systemBlue,
                        allowFontScaling: false,
                        style: {
                          fontFamily: 'SF Mono',
                          fontSize: 12,
                          fontWeight: '600',
                          color: '#FFFFFF',
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            type: 'View',
            testID: 'theme-card-surfaces',
            style: {
              flexDirection: 'column',
              width: cardWidth,
              backgroundColor: 'secondarySystemGroupedBackground',
              borderRadius: 20,
              cornerCurve: 'continuous',
              padding: 18,
              gap: 10,
            },
            children: [
              {
                type: 'Text',
                testID: 'theme-surfaces-title',
                text: 'Surface Hierarchy',
                style: {
                  width: cardWidth - 36,
                  fontFamily: 'SF Pro',
                  fontSize: 17,
                  fontWeight: '600',
                  lineHeight: 22,
                  color: 'label',
                },
              },
              {
                type: 'View',
                testID: 'theme-elevated-chip',
                style: {
                  width: cardWidth - 36,
                  backgroundColor: 'tertiarySystemBackground',
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: 'separator',
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                },
                children: [
                  {
                    type: 'Text',
                    testID: 'theme-elevated-label',
                    text: `Background ${tokens.systemGroupedBackground} • Card ${tokens.secondarySystemGroupedBackground}`,
                    style: {
                      width: cardWidth - 64,
                      fontFamily: 'SF Pro Text',
                      fontSize: 14,
                      fontWeight: '500',
                      lineHeight: 19,
                      color: 'label',
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      buildIOSTabBar({
        width,
        colorScheme: theme.colorScheme,
        activeTabId: 'display',
        tabs: [
          { id: 'display', title: 'Display', systemImage: 'gearshape.fill' },
          { id: 'explore', title: 'Explore', systemImage: 'house.fill' },
          { id: 'profile', title: 'Profile', systemImage: 'person.fill' },
        ],
      }),
    ],
  };
}

describe('Todo 19: Dark Mode semantic tokens, useColorScheme, and Dynamic Type scaling', () => {
  test('defines semantic iOS Light & Dark tokens and resolves them cleanly', () => {
    expect(LIGHT_THEME_TOKENS.systemBackground).toBe('#FFFFFF');
    expect(DARK_THEME_TOKENS.systemBackground).toBe('#000000');
    expect(LIGHT_THEME_TOKENS.secondarySystemBackground).toBe('#F2F2F7');
    expect(DARK_THEME_TOKENS.secondarySystemBackground).toBe('#1C1C1E');
    expect(LIGHT_THEME_TOKENS.label).toBe('#000000');
    expect(DARK_THEME_TOKENS.label).toBe('#FFFFFF');
    expect(LIGHT_THEME_TOKENS.systemBlue).toBe('#007AFF');
    expect(DARK_THEME_TOKENS.systemBlue).toBe('#0A84FF');

    expect(resolveSemanticColor('systemBackground', 'light')).toBe('#FFFFFF');
    expect(resolveSemanticColor('systemBackground', 'dark')).toBe('#000000');
    expect(resolveSemanticColor('semantic:secondarySystemBackground', 'dark')).toBe('#1C1C1E');
    expect(resolveSemanticColor('#FF3B30', 'dark')).toBe('#FF3B30');

    expect(getStatusBarStyleForColorScheme('light')).toBe('dark');
    expect(getStatusBarStyleForColorScheme('dark')).toBe('light');
  });

  test('failure path: clamps out-of-range and non-finite Dynamic Type scales strictly to [0.85, 1.5]', () => {
    expect(DYNAMIC_TYPE_MIN_SCALE).toBe(0.85);
    expect(DYNAMIC_TYPE_MAX_SCALE).toBe(1.5);
    expect(DEFAULT_DYNAMIC_TYPE_SCALE).toBe(1.0);

    expect(clampDynamicTypeScale(0.2)).toBe(0.85);
    expect(clampDynamicTypeScale(-3.0)).toBe(0.85);
    expect(clampDynamicTypeScale(0)).toBe(0.85);
    expect(clampDynamicTypeScale(3.5)).toBe(1.5);
    expect(clampDynamicTypeScale(999)).toBe(1.5);
    expect(clampDynamicTypeScale(Number.NaN)).toBe(1.0);
    expect(clampDynamicTypeScale(Number.POSITIVE_INFINITY)).toBe(1.0);
    expect(clampDynamicTypeScale(Number.NEGATIVE_INFINITY)).toBe(1.0);
    expect(clampDynamicTypeScale(undefined)).toBe(1.0);
    expect(clampDynamicTypeScale(1.3)).toBe(1.3);

    expect(normalizeThemeEnvironment({ colorScheme: 'dark', dynamicTypeScale: 0.2 })).toEqual({
      colorScheme: 'dark',
      dynamicTypeScale: 0.85,
    });
    expect(normalizeThemeEnvironment({ colorScheme: 'light', dynamicTypeScale: 3.5 })).toEqual({
      colorScheme: 'light',
      dynamicTypeScale: 1.5,
    });

    // React Native setter clamps safely to iOS AX5 Dynamic Type bounds [0.82, 3.1]
    expect(setDynamicTypeScale(0.2)).toBe(0.82);
    expect(getDynamicTypeScale()).toBe(0.82);
    expect(setDynamicTypeScale(3.5)).toBe(3.1);
    expect(getDynamicTypeScale()).toBe(3.1);
    expect(setDynamicTypeScale(Number.NaN)).toBe(1.0);
    expect(getDynamicTypeScale()).toBe(1.0);
  });

  test('updates React Native useColorScheme() and Appearance listeners reactively', () => {
    setColorScheme('light');
    setDynamicTypeScale(1.0);

    const observedEvents: Array<{ colorScheme: ColorScheme; dynamicTypeScale: number }> = [];
    const sub = Appearance.addChangeListener((prefs) => {
      observedEvents.push(prefs);
    });

    const renderedSchemes: ColorScheme[] = [];
    const renderedScales: number[] = [];

    function ThemeConsumer() {
      const scheme = useColorScheme();
      const dtScale = useDynamicTypeScale();
      renderedSchemes.push(scheme);
      renderedScales.push(dtScale);
      const tokens = getThemeTokens(scheme);
      return React.createElement(
        RNView as any,
        {
          testID: 'rn-theme-box',
          style: { width: 300, height: 100, backgroundColor: tokens.systemBackground },
        },
        React.createElement(
          RNText as any,
          {
            testID: 'rn-theme-label',
            style: { color: tokens.label, fontSize: 16 },
          },
          `Scheme: ${scheme}`
        ),
        React.createElement(
          RNText as any,
          {
            testID: 'rn-theme-manual-label',
            allowFontScaling: false,
            style: { color: tokens.label, fontSize: scaleFontSize(16, dtScale) },
          },
          `Manual: ${dtScale}`
        )
      );
    }

    const root = createOpenPeachRoot();
    const layoutRootTree = () => {
      const tree = root.getSceneTree();
      if (!tree) throw new Error('ThemeConsumer rendered no scene tree');
      return computeLayout(tree);
    };
    try {
      flushSync(() => {
        root.render(React.createElement(ThemeConsumer));
      });
      expect(Appearance.getColorScheme()).toBe('light');
      expect(renderedSchemes[renderedSchemes.length - 1]).toBe('light');
      let box = findByTestId(layoutRootTree(), 'rn-theme-box');
      expect(['#FFFFFF', 'rgba(255, 255, 255, 1)']).toContain(box?.style?.backgroundColor ?? '');

      // Flip to Dark Mode + 1.3x Dynamic Type
      flushSync(() => {
        setColorScheme('dark');
        setDynamicTypeScale(1.3);
      });
      expect(Appearance.getColorScheme()).toBe('dark');
      expect(renderedSchemes[renderedSchemes.length - 1]).toBe('dark');
      expect(renderedScales[renderedScales.length - 1]).toBe(1.3);
      box = findByTestId(layoutRootTree(), 'rn-theme-box');
      expect(['#000000', 'rgba(0, 0, 0, 1)']).toContain(box?.style?.backgroundColor ?? '');
      const label = findByTestId(layoutRootTree(), 'rn-theme-label');
      expect(['#FFFFFF', 'rgba(255, 255, 255, 1)']).toContain(label?.style?.color ?? '');
      expect(label?.style?.fontSize).toBeCloseTo(20.8, 1);
      const manualLabel = findByTestId(layoutRootTree(), 'rn-theme-manual-label');
      expect(manualLabel?.style?.fontSize).toBeCloseTo(20.8, 1);

      expect(observedEvents.length).toBeGreaterThanOrEqual(2);
      expect(observedEvents[observedEvents.length - 1]).toEqual({
        colorScheme: 'dark',
        dynamicTypeScale: 1.3,
      });
    } finally {
      sub.remove();
      root.unmount();
      setColorScheme('light');
      setDynamicTypeScale(1.0);
    }
  });

  test('applies Dark Mode semantic tokens, light status bar, and Dynamic Type 1.3x reflow on SceneNodeInput trees', () => {
    const buildThemedScene = (scheme: ColorScheme, dynamicTypeScale: number): SceneNodeInput => {
      const tokens = getThemeTokens(scheme);
      return {
        type: 'View',
        testID: 'themed-root',
        style: {
          width: 402,
          height: 874,
          backgroundColor: tokens.systemGroupedBackground,
          flexDirection: 'column',
        },
        children: [
          buildIOSStatusBar({
            width: 402,
            style: getStatusBarStyleForColorScheme(scheme),
          }),
          {
            type: 'Text',
            testID: 'nav-large-title',
            text: 'Settings',
            style: {
              fontSize: scaleFontSize(34, dynamicTypeScale),
              fontWeight: '700',
              color: tokens.label,
            },
          },
          {
            type: 'View',
            testID: 'landmarks-list-card',
            style: {
              backgroundColor: tokens.secondarySystemGroupedBackground,
              borderRadius: 12,
              padding: 16,
            },
            children: [
              {
                type: 'Text',
                text: 'Display & Brightness with Dynamic Type Reflow',
                style: {
                  fontSize: scaleFontSize(17, dynamicTypeScale),
                  color: tokens.label,
                },
              },
            ],
          },
        ],
      };
    };

    const lightScene = buildThemedScene('light', 1.0);
    const darkScene = buildThemedScene('dark', 1.3);

    expect(lightScene.style?.backgroundColor).toBe('#F2F2F7');
    expect(darkScene.style?.backgroundColor).toBe('#000000');

    const lightCard = findByTestId(computeLayout(lightScene), 'landmarks-list-card');
    const darkCard = findByTestId(computeLayout(darkScene), 'landmarks-list-card');
    expect(lightCard?.style?.backgroundColor).toBe('#FFFFFF');
    expect(darkCard?.style?.backgroundColor).toBe('#1C1C1E');

    const darkStatusTime = findByTestId(computeLayout(darkScene), 'ios-status-time');
    expect(darkStatusTime?.style?.color).toBe('#FFFFFF');

    const lightTitle = findByTestId(computeLayout(lightScene), 'nav-large-title');
    const darkTitle = findByTestId(computeLayout(darkScene), 'nav-large-title');
    expect(lightTitle?.style?.fontSize).toBe(34);
    expect(darkTitle?.style?.fontSize).toBeCloseTo(44.2, 1);
    expect(darkTitle?.style?.color).toBe('#FFFFFF');
  });

  test('renders Light, Dark, and Dark + Dynamic Type 1.3x PNGs with real Skia and zero text clipping', async () => {
    const restoreMeasurer = await installSkiaTextMeasurer();
    try {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

      const lightLayout = computeLayout(buildShowcaseScene('light', 1.0), {
        x: 0,
        y: 0,
        width: 402,
        height: 874,
      });
      const darkLayout = computeLayout(buildShowcaseScene('dark', 1.0), {
        x: 0,
        y: 0,
        width: 402,
        height: 874,
      });
      const darkDt13Layout = computeLayout(buildShowcaseScene('dark', 1.3), {
        x: 0,
        y: 0,
        width: 402,
        height: 874,
      });

      // Verify status bar reserves exact 54pt top safe area in both Light and Dark modes (zero overlap)
      const lightHeader = findByTestId(lightLayout, 'theme-header')!;
      const darkHeader = findByTestId(darkLayout, 'theme-header')!;
      const darkDt13Header = findByTestId(darkDt13Layout, 'theme-header')!;
      expect(lightHeader.modelRect.y).toBe(54);
      expect(darkHeader.modelRect.y).toBe(54);
      expect(darkDt13Header.modelRect.y).toBe(54);

      // Verify layout reflow & zero text clipping at 1.3x Dynamic Type
      const para1x = findByTestId(darkLayout, 'theme-reflow-paragraph')!;
      const para13x = findByTestId(darkDt13Layout, 'theme-reflow-paragraph')!;
      expect(para1x.style?.fontSize).toBe(15);
      expect(para13x.style?.fontSize).toBeCloseTo(19.5, 1);

      const measured1x = await measureTextWithSkia(
        para1x.text,
        para1x.style,
        para1x.modelRect.width
      );
      const measured13x = await measureTextWithSkia(
        para13x.text,
        para13x.style,
        para13x.modelRect.width
      );
      expect(measured13x.lines.length).toBeGreaterThan(measured1x.lines.length);
      expect(para13x.modelRect.height).toBeGreaterThan(para1x.modelRect.height);
      expect(para13x.modelRect.height).toBeGreaterThanOrEqual(measured13x.height - 0.5);

      // Verify separator below paragraph reflowed downward without overlap
      const sep13x = findByTestId(darkDt13Layout, 'theme-card-separator')!;
      expect(sep13x.modelRect.y).toBeGreaterThanOrEqual(
        para13x.modelRect.y + para13x.modelRect.height - 0.5
      );

      // Verify cards stay above the bottom tab bar without clipping into chrome
      const surfacesCard13x = findByTestId(darkDt13Layout, 'theme-card-surfaces')!;
      expect(surfacesCard13x.modelRect.y + surfacesCard13x.modelRect.height).toBeLessThanOrEqual(
        874 - IOS_TAB_BAR_HEIGHT
      );

      // Render all 3 states with real Skia
      const [lightRender, darkRender, darkDt13Render] = await Promise.all([
        renderSceneWithSkia(lightLayout, { width: 402, height: 874, scale: 2 }),
        renderSceneWithSkia(darkLayout, { width: 402, height: 874, scale: 2 }),
        renderSceneWithSkia(darkDt13Layout, { width: 402, height: 874, scale: 2 }),
      ]);

      const lightPngPath = path.join(EVIDENCE_DIR, 'theme-light.png');
      const darkPngPath = path.join(EVIDENCE_DIR, 'theme-dark.png');
      const darkDt13PngPath = path.join(EVIDENCE_DIR, 'theme-dark-dt13.png');

      fs.writeFileSync(lightPngPath, lightRender.png);
      fs.writeFileSync(darkPngPath, darkRender.png);
      fs.writeFileSync(darkDt13PngPath, darkDt13Render.png);

      expect(lightRender.png.byteLength).toBeGreaterThan(5000);
      expect(darkRender.png.byteLength).toBeGreaterThan(5000);
      expect(darkDt13Render.png.byteLength).toBeGreaterThan(5000);

      // Sample top-left grouped background pixel (10, 10) at 2x -> (20, 20)
      const [lr, lg, lb] = sampleRgbaPixel(lightRender.rgba, lightRender.width, 20, 20);
      expect(lr).toBeGreaterThanOrEqual(238);
      expect(lg).toBeGreaterThanOrEqual(238);
      expect(lb).toBeGreaterThanOrEqual(242);

      const [dr, dg, db] = sampleRgbaPixel(darkRender.rgba, darkRender.width, 20, 20);
      expect(dr).toBeLessThanOrEqual(5);
      expect(dg).toBeLessThanOrEqual(5);
      expect(db).toBeLessThanOrEqual(5);

      // Sample primary card surface pixel near card corner (30, 180) at 2x -> (60, 360)
      const cardNodeDark = findByTestId(darkLayout, 'theme-card-primary')!;
      const cardSampleX = Math.round((cardNodeDark.modelRect.x + 8) * 2);
      const cardSampleY = Math.round((cardNodeDark.modelRect.y + 8) * 2);
      const [cr, cg, cb] = sampleRgbaPixel(
        darkRender.rgba,
        darkRender.width,
        cardSampleX,
        cardSampleY
      );
      // #1C1C1E -> (28, 28, 30)
      expect(Math.abs(cr - 28)).toBeLessThanOrEqual(4);
      expect(Math.abs(cg - 28)).toBeLessThanOrEqual(4);
      expect(Math.abs(cb - 30)).toBeLessThanOrEqual(4);
    } finally {
      restoreMeasurer();
    }
  });

  test('wires browser runtime setTheme(), index.html controls, and SwiftUI @Environment(\\.colorScheme)', async () => {
    const rt = await createBrowserC1ShowcaseRuntime({ width: 402, height: 874 });
    const lightFrame = rt.render();
    expect((lightFrame.scene as LayoutNode).style?.backgroundColor).toBe('#F2F2F7');

    const darkFrame = rt.setTheme({ colorScheme: 'dark', dynamicTypeScale: 1.3 });
    expect((darkFrame.scene as LayoutNode).style?.backgroundColor).toBe('#000000');
    expect(rt.getTheme()).toEqual({ colorScheme: 'dark', dynamicTypeScale: 1.3 });

    // Out-of-range scale in browser runtime clamps safely
    rt.setTheme({ dynamicTypeScale: 5.0 });
    expect(rt.getTheme().dynamicTypeScale).toBe(1.5);

    // Verify web UI controls exist in packages/web/public/index.html
    const html = fs.readFileSync(path.join(REPO_ROOT, 'packages/web/public/index.html'), 'utf8');
    expect(html).toContain('id="btn-color-scheme"');
    expect(html).toContain('id="dynamic-type-slider"');
    expect(html).toContain('min="0.85"');
    expect(html).toContain('max="1.5"');

    // Verify OpenPeachSDK SwiftUI defines ColorScheme, EnvironmentValues & preferredColorScheme
    const envSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'swift/OpenPeachSDK/Sources/SwiftUI/StateAndEnvironment.swift'),
      'utf8'
    );
    const modSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'swift/OpenPeachSDK/Sources/SwiftUI/TypesAndModifiers.swift'),
      'utf8'
    );
    expect(envSrc).toContain('public enum ColorScheme');
    expect(envSrc).toContain('EnvironmentValues');
    expect(modSrc).toContain('preferredColorScheme');
  });
});
