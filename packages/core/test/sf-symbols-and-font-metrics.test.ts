import { describe, expect, test } from 'bun:test';
import {
  SF_SYMBOL_VECTOR_PATHS,
  resolveSfSymbolPath,
  getCrossPlatformFontCalibration,
  resolveActiveDefaultFontFamily,
  computeLayout,
  getCanvasKit,
  renderSceneWithSkia,
} from '../src/index.ts';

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
