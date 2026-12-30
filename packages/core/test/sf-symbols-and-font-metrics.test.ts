import { describe, expect, test } from 'bun:test';
import {
  SF_SYMBOL_VECTOR_PATHS,
  resolveSfSymbolPath,
  resolveSfSymbolLayers,
  getCrossPlatformFontCalibration,
  resolveActiveDefaultFontFamily,
  computeLayout,
  getCanvasKit,
  renderSceneWithSkia,
} from '../src/index.ts';
import { rasterizeSfSymbolWithAppKit } from '../src/ffi.ts';

const REQUIRED_SYMBOLS = [
  // Navigation
  'chevron.left',
  'chevron.right',
  'chevron.up',
  'chevron.down',
  'arrow.left',
  'arrow.right',
  'arrow.up',
  'arrow.down',
  'xmark',
  'xmark.circle.fill',
  'plus',
  'plus.circle.fill',
  'minus',
  'checkmark',
  'checkmark.circle.fill',
  // Tab / App
  'house',
  'house.fill',
  'magnifyingglass',
  'gear',
  'gearshape.fill',
  'person',
  'person.fill',
  'person.circle.fill',
  'bell',
  'bell.fill',
  'heart',
  'heart.fill',
  'star',
  'star.fill',
  'bookmark',
  'bookmark.fill',
  'folder',
  'folder.fill',
  'doc',
  'doc.text',
  // Media / Device
  'play.fill',
  'pause.fill',
  'stop.fill',
  'camera',
  'camera.fill',
  'photo',
  'mic.fill',
  'speaker.wave.2.fill',
  'wifi',
  'battery.100',
  'location.fill',
  'map.fill',
  // Commerce / Charts / Actions
  'cart',
  'cart.fill',
  'creditcard',
  'chart.bar.fill',
  'chart.line.uptrend.xyaxis',
  'square.and.arrow.up',
  'trash',
  'trash.fill',
  'pencil',
  'ellipsis',
  'info.circle',
  'exclamationmark.triangle.fill',
  'lock.fill',
  'sun.max.fill',
  'moon.fill',
  'flame.fill',
  'figure.walk',
  'book.fill',
  'sparkles',
  'globe',
] as const;

describe('Track P3 — Expanded SF Symbols Vector Registry', () => {
  test('contains >= 60 unique SF Symbols with valid SVG path data (M...) and viewBox', async () => {
    const keys = Object.keys(SF_SYMBOL_VECTOR_PATHS);
    expect(keys.length).toBeGreaterThanOrEqual(60);

    for (const required of REQUIRED_SYMBOLS) {
      const spec = resolveSfSymbolPath(required);
      expect(spec).not.toBeNull();
      expect(spec!.name).toBe(required);
    }

    const ck = await getCanvasKit();
    for (const key of keys) {
      const spec = SF_SYMBOL_VECTOR_PATHS[key]!;
      expect(spec.name).toBe(key);
      expect(spec.path.trim().startsWith('M')).toBe(true);
      expect(spec.viewBox.width).toBeGreaterThan(0);
      expect(spec.viewBox.height).toBeGreaterThan(0);

      const skPath = ck.Path.MakeFromSVGString(spec.path);
      expect(skPath).not.toBeNull();
      if (skPath) {
        const bounds = skPath.computeTightBounds();
        expect(bounds[2]! - bounds[0]!).toBeGreaterThan(0);
        expect(bounds[3]! - bounds[1]!).toBeGreaterThan(0);
        skPath.delete();
      }
    }
  });

  test('supports .fill fallback to base outline and returns null cleanly for unknown symbols', () => {
    // Symbols that exist in outline form without an explicit .fill entry fall back cleanly
    const creditcardFill = resolveSfSymbolPath('creditcard.fill');
    expect(creditcardFill).not.toBeNull();
    expect(creditcardFill!.path).toBe(SF_SYMBOL_VECTOR_PATHS['creditcard']!.path);

    const pencilFill = resolveSfSymbolPath('pencil.fill');
    expect(pencilFill).not.toBeNull();
    expect(pencilFill!.path).toBe(SF_SYMBOL_VECTOR_PATHS['pencil']!.path);

    const globeFill = resolveSfSymbolPath('globe.fill');
    expect(globeFill).not.toBeNull();
    expect(globeFill!.path).toBe(SF_SYMBOL_VECTOR_PATHS['globe']!.path);

    // Unknown or empty symbols return null without throwing
    expect(resolveSfSymbolPath('nonexistent.symbol.xyz')).toBeNull();
    expect(resolveSfSymbolPath('nonexistent.symbol.fill')).toBeNull();
    expect(resolveSfSymbolPath('')).toBeNull();
    expect(resolveSfSymbolPath('   ')).toBeNull();
  });

  test('renders SF Symbol nodes to non-blank RGBA pixels in Skia under OPENPEACH_DISABLE_SYSTEM_FONTS=1', async () => {
    const tree = computeLayout(
      {
        type: 'View',
        style: {
          width: 240,
          height: 120,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-around',
          backgroundColor: '#FFFFFF',
          padding: 16,
        },
        children: [
          {
            type: 'View',
            testID: 'sf-heart',
            sfSymbol: 'heart.fill',
            style: { width: 44, height: 44, color: '#FF2D55' },
          },
          {
            type: 'View',
            testID: 'sf-chart',
            props: { sfSymbol: 'chart.line.uptrend.xyaxis' },
            style: { width: 44, height: 44, color: '#007AFF' },
          },
          {
            type: 'View',
            testID: 'sf-fallback-fill',
            sfSymbol: 'sparkles.fill',
            style: { width: 44, height: 44, color: '#FF9500' },
          },
          {
            type: 'View',
            testID: 'sf-unknown',
            sfSymbol: 'unknown.symbol.doesnotexist',
            style: { width: 24, height: 24, color: '#34C759' },
          },
        ],
      },
      { x: 0, y: 0, width: 240, height: 120 }
    );

    const rendered = await renderSceneWithSkia(tree, {
      width: 240,
      height: 120,
      scale: 2,
      backgroundColor: '#FFFFFF',
    });

    expect(rendered.width).toBe(480);
    expect(rendered.height).toBe(240);
    expect(rendered.rgba.byteLength).toBe(480 * 240 * 4);

    let redIconPixels = 0;
    let blueIconPixels = 0;
    let orangeIconPixels = 0;
    for (let i = 0; i < rendered.rgba.length; i += 4) {
      const r = rendered.rgba[i]!;
      const g = rendered.rgba[i + 1]!;
      const b = rendered.rgba[i + 2]!;
      if (r > 200 && g < 100 && b < 130) redIconPixels++;
      if (b > 200 && r < 60 && g < 160) blueIconPixels++;
      if (r > 200 && g > 110 && g < 190 && b < 60) orangeIconPixels++;
    }

    expect(redIconPixels).toBeGreaterThan(200);
    expect(blueIconPixels).toBeGreaterThan(150);
    expect(orangeIconPixels).toBeGreaterThan(150);
  });

  test('contains >= 160 unique SF Symbols covering WeatherKit, Navigation/Controls, System/Status, and SwiftUIConformanceApp', async () => {
    const keys = Object.keys(SF_SYMBOL_VECTOR_PATHS);
    expect(keys.length).toBeGreaterThanOrEqual(160);

    const weatherAndSystemSymbols = [
      // WeatherKit & Weather
      'cloud',
      'cloud.fill',
      'cloud.sun.fill',
      'cloud.moon.fill',
      'cloud.rain.fill',
      'cloud.sun.rain.fill',
      'cloud.heavyrain.fill',
      'cloud.drizzle.fill',
      'cloud.bolt.fill',
      'cloud.bolt.rain.fill',
      'cloud.snow.fill',
      'cloud.fog.fill',
      'wind',
      'thermometer.medium',
      'thermometer.sun.fill',
      'humidity.fill',
      'drop.fill',
      'sunrise.fill',
      'sunset.fill',
      'aqi.medium',
      'eye.fill',
      'gauge.with.needle',
      'moon.stars.fill',
      // Navigation & Controls
      'chevron.up.chevron.down',
      'chevron.backward',
      'chevron.right.circle.fill',
      'sidebar.left',
      'line.3.horizontal',
      'ellipsis.circle',
      'arrow.clockwise',
      'arrow.uturn.backward',
      'slider.horizontal.3',
      'list.bullet',
      'rectangle.topthird.inset.filled',
      'number.circle.fill',
      'safari.fill',
      'personalhotspot',
      'dot.radiowaves.left.and.right',
      // System & Status
      'location',
      'location.north.fill',
      'mappin.and.ellipse',
      'clock',
      'calendar',
      'envelope',
      'phone',
      'message',
      'paperplane',
      'wifi.slash',
      'airplane',
      'battery.0',
      'battery.25',
      'battery.50',
      'battery.75',
      'eye.slash',
      'checkmark.circle',
      'xmark.circle',
      'plus.circle',
      'minus.circle',
      'info.circle.fill',
      'bell.badge.fill',
    ];

    for (const symName of weatherAndSystemSymbols) {
      const spec = resolveSfSymbolPath(symName);
      expect(spec).not.toBeNull();
      expect(spec!.name).toBe(symName);
    }

    // Validate every layer path across the entire registry parses cleanly in CanvasKit
    const ck = await getCanvasKit();
    for (const key of keys) {
      const spec = SF_SYMBOL_VECTOR_PATHS[key]!;
      if (spec.layers) {
        for (const layer of spec.layers) {
          const lp = ck.Path.MakeFromSVGString(layer.path);
          expect(lp).not.toBeNull();
          if (lp) {
            const b = lp.computeTightBounds();
            expect(b[2]! - b[0]!).toBeGreaterThan(0);
            expect(b[3]! - b[1]!).toBeGreaterThan(0);
            lp.delete();
          }
        }
      }
    }
  });

  test('renders multicolor cloud.rain.fill with distinct white cloud and blue rain pixels, plus hierarchical and palette modes', async () => {
    const rainSpec = resolveSfSymbolPath('cloud.rain.fill')!;
    const multiLayers = resolveSfSymbolLayers(rainSpec, 'multicolor', '#FFFFFF');
    expect(multiLayers.length).toBe(2);
    expect(multiLayers[0]!.color).toBe('#FFFFFF');
    expect(multiLayers[1]!.color).toBe('#0A84FF');

    const hierLayers = resolveSfSymbolLayers(rainSpec, 'hierarchical', '#0A84FF');
    expect(hierLayers[0]!.opacity).toBe(1);
    expect(hierLayers[1]!.opacity).toBe(0.5);

    const palLayers = resolveSfSymbolLayers(rainSpec, 'palette', '#FFFFFF', ['#FF9500', '#0A84FF']);
    expect(palLayers[0]!.color).toBe('#FF9500');
    expect(palLayers[1]!.color).toBe('#0A84FF');

    // Render multicolor cloud.rain.fill on dark background and verify white + blue pixels
    const multiTree = computeLayout(
      {
        type: 'View',
        style: {
          width: 120,
          height: 120,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#141824',
        },
        children: [
          {
            type: 'View',
            testID: 'sf-cloud-rain-multicolor',
            sfSymbol: 'cloud.rain.fill',
            style: {
              width: 80,
              height: 80,
              color: '#FFFFFF',
              symbolRenderingMode: 'multicolor',
            },
          },
          {
            type: 'View',
            testID: 'sf-nonexistent-multicolor',
            sfSymbol: 'totally.nonexistent.symbol.999',
            style: {
              width: 24,
              height: 24,
              color: '#FFFFFF',
              symbolRenderingMode: 'multicolor',
            },
          },
        ],
      },
      { x: 0, y: 0, width: 120, height: 120 }
    );

    const rendered = await renderSceneWithSkia(multiTree, {
      width: 120,
      height: 120,
      scale: 2,
      backgroundColor: '#141824',
    });

    let whiteCloudPixels = 0;
    let blueRainPixels = 0;
    for (let i = 0; i < rendered.rgba.length; i += 4) {
      const r = rendered.rgba[i]!;
      const g = rendered.rgba[i + 1]!;
      const b = rendered.rgba[i + 2]!;
      if (r > 235 && g > 235 && b > 235) whiteCloudPixels++;
      if (b > 200 && ((r < 50 && g > 90 && g < 180) || (r < 90 && g > 180))) blueRainPixels++;
    }

    expect(whiteCloudPixels).toBeGreaterThan(800);
    expect(blueRainPixels).toBeGreaterThan(200);

    // Render palette mode (orange cloud + blue rain) and verify orange + blue pixels
    const paletteTree = computeLayout(
      {
        type: 'View',
        style: {
          width: 100,
          height: 100,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#141824',
        },
        children: [
          {
            type: 'View',
            sfSymbol: 'cloud.rain.fill',
            style: {
              width: 72,
              height: 72,
              symbolRenderingMode: 'palette',
              foregroundPalette: ['#FF9500', '#0A84FF'],
            },
          },
        ],
      },
      { x: 0, y: 0, width: 100, height: 100 }
    );

    const palRendered = await renderSceneWithSkia(paletteTree, {
      width: 100,
      height: 100,
      scale: 2,
      backgroundColor: '#141824',
    });

    let orangeCloudPixels = 0;
    let palBlueRainPixels = 0;
    for (let i = 0; i < palRendered.rgba.length; i += 4) {
      const r = palRendered.rgba[i]!;
      const g = palRendered.rgba[i + 1]!;
      const b = palRendered.rgba[i + 2]!;
      if (r > 220 && g > 120 && g < 180 && b < 40) orangeCloudPixels++;
      if (b > 200 && r < 50 && g > 90 && g < 180) palBlueRainPixels++;
    }
    expect(orangeCloudPixels).toBeGreaterThan(500);
    expect(palBlueRainPixels).toBeGreaterThan(150);
  });
});

describe('Track P3 — Cross-Platform Font Metric Calibration', () => {
  test('returns calibrated metrics when Inter/JetBrains Mono fallback is active under OPENPEACH_DISABLE_SYSTEM_FONTS=1', () => {
    const activeSans = resolveActiveDefaultFontFamily('sans', {
      env: { OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
    });
    const activeMono = resolveActiveDefaultFontFamily('mono', {
      env: { OPENPEACH_DISABLE_SYSTEM_FONTS: '1' },
    });
    expect(activeSans).toBe('Inter');
    expect(activeMono).toBe('JetBrains Mono');

    const sfTextCal = getCrossPlatformFontCalibration('SF Pro Text', activeSans);
    expect(sfTextCal.letterSpacingAdjust).toBeLessThan(0);
    expect(sfTextCal.lineHeightScale).toBeLessThan(1);
    expect(sfTextCal.lineHeightScale).toBeGreaterThan(0.9);
    expect(sfTextCal.widthScale).toBeLessThan(1);
    expect(sfTextCal.widthScale).toBeGreaterThan(0.9);

    const sfDisplayCal = getCrossPlatformFontCalibration('SF Pro Display', activeSans);
    expect(sfDisplayCal.letterSpacingAdjust).toBeLessThan(sfTextCal.letterSpacingAdjust);
    expect(sfDisplayCal.widthScale).toBeLessThan(sfTextCal.widthScale);

    const appleSysCal = getCrossPlatformFontCalibration('-apple-system', activeSans);
    expect(appleSysCal).toEqual(sfTextCal);

    const sfMonoCal = getCrossPlatformFontCalibration('SF Mono', activeMono);
    expect(sfMonoCal.letterSpacingAdjust).toBeLessThan(0);
    expect(sfMonoCal.lineHeightScale).toBeLessThan(1);
    expect(sfMonoCal.widthScale).toBeLessThan(1);

    const menloCal = getCrossPlatformFontCalibration('Menlo', activeMono);
    expect(menloCal).toEqual(sfMonoCal);
  });

  test('returns neutral identity metrics when native SF Pro / SF Mono is active', () => {
    const neutral = { letterSpacingAdjust: 0, lineHeightScale: 1, widthScale: 1 };

    expect(getCrossPlatformFontCalibration('SF Pro Text', 'SF Pro Text')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('SF Pro Text', 'SF Pro')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('SF Pro Display', 'SF Pro Display')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('-apple-system', 'SF Pro')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('SF Mono', 'SF Mono')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('Menlo', 'SF Mono')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('Inter', 'Inter')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('', 'Inter')).toEqual(neutral);
    expect(getCrossPlatformFontCalibration('SF Pro Text', '')).toEqual(neutral);
  });
});

describe.skipIf(process.platform !== 'darwin')('system symbols of one color', () => {
  const draw = (alpha: number) =>
    rasterizeSfSymbolWithAppKit({
      symbolName: 'checkmark.circle.fill',
      widthPt: 40,
      heightPt: 40,
      scale: 1,
      pointSize: 30,
      mode: 'monochrome',
      primaryColor: [1, 1, 1, alpha],
    })!.rgba;

  test('have the opacity of the color', () => {
    const alphas = draw(0.3).filter((_, i) => i % 4 === 3);
    expect(Math.max(...alphas)).toBe(Math.round(0.3 * 255));
  });

  test('show the ground through what they cut out', () => {
    const rgba = draw(1);
    const alphaAt = (x: number, y: number) => rgba[(y * 40 + x) * 4 + 3]!;
    // The row through the middle crosses the circle, the check mark and the circle again.
    const row = Array.from({ length: 40 }, (_, x) => alphaAt(x, 20));
    const [first, last] = [row.findIndex((a) => a > 200), row.findLastIndex((a) => a > 200)];
    expect(Math.min(...row.slice(first, last))).toBeLessThan(60);
  });
});
