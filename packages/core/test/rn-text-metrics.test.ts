import { describe, expect, test } from 'bun:test';
import { computeLayout, renderSceneWithSkia, type SceneNodeInput } from '../src/index.ts';
import { DEVICE_PRESETS } from '../src/device-presets.ts';
import { IOS_SYSTEM_FONT_VERTICAL_METRICS, rasterizeTextWithCoreText } from '../src/ffi.ts';

// The CoreText rasterizer exists only on macOS; these tests pin React Native iOS text layout.
const onMac = process.platform === 'darwin';
const SCALE = DEVICE_PRESETS['iphone-17-pro'].scale;

function iosAscent(fontSize: number): number {
  return (fontSize * IOS_SYSTEM_FONT_VERTICAL_METRICS.ascender) / IOS_SYSTEM_FONT_VERTICAL_METRICS.unitsPerEm;
}
function iosDescent(fontSize: number): number {
  return (fontSize * IOS_SYSTEM_FONT_VERTICAL_METRICS.descender) / IOS_SYSTEM_FONT_VERTICAL_METRICS.unitsPerEm;
}

function rasterizeBlack(text: string, fontSize: number, lineHeight: number, widthPt = 200, heightPt = 80) {
  const bmp = rasterizeTextWithCoreText({
    text,
    widthPt,
    heightPt,
    scale: SCALE,
    fontSize,
    fontWeight: 400,
    colorR: 0,
    colorG: 0,
    colorB: 0,
    colorA: 1,
    textAlign: 'left',
    lineHeight,
  });
  if (!bmp) throw new Error('CoreText rasterizer unavailable');
  return bmp;
}

// Glyph rows reach down to the baseline, which CoreText snaps to the device pixel grid.
function inkRowRuns(bmp: { widthPx: number; heightPx: number; rgba: Uint8Array }): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let start = -1;
  for (let y = 0; y < bmp.heightPx; y++) {
    let ink = false;
    for (let x = 0; x < bmp.widthPx && !ink; x++) {
      ink = bmp.rgba[(y * bmp.widthPx + x) * 4 + 3]! > 127;
    }
    if (ink && start < 0) start = y;
    if (!ink && start >= 0) {
      runs.push([start, y]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, bmp.heightPx]);
  return runs;
}

describe('React Native iOS text metrics', () => {
  test.skipIf(!onMac)('lineHeight below UIFont.lineHeight clamps the line: baseline = lineHeight - descent', () => {
    // ThemedText "title": fontSize 32, lineHeight 32 (UIFont.lineHeight is ~38.2pt).
    const runs = inkRowRuns(rasterizeBlack('H', 32, 32));
    expect(runs.length).toBe(1);
    expect(runs[0]![1]).toBe(Math.ceil((32 - iosDescent(32)) * SCALE));
  });

  test.skipIf(!onMac)('lineHeight above UIFont.lineHeight centres each line (RCTApplyBaselineOffset)', () => {
    // ThemedText "default": fontSize 16, lineHeight 24, two lines one lineHeight apart.
    const runs = inkRowRuns(rasterizeBlack('E\nE', 16, 24));
    const firstBaselinePx = ((24 + iosAscent(16) - iosDescent(16)) / 2) * SCALE;
    expect(runs.length).toBe(2);
    expect(runs[0]![1]).toBe(Math.ceil(firstBaselinePx));
    expect(runs[1]![1]).toBe(Math.ceil(firstBaselinePx + 24 * SCALE));
  });

  test.skipIf(!onMac)('wraps at exactly the laid-out width like TextKit (no extra slack)', () => {
    // with-react-navigation Step 3 paragraph: its CoreText advance is a fraction of a point wider
    // than the 338pt column (402pt screen minus ParallaxScrollView padding 32 on each side), so
    // iOS breaks after "reset-".
    const text = "When you're ready, run npm run reset-project";
    const column = DEVICE_PRESETS['iphone-17-pro'].width - 2 * 32;
    const bmp = rasterizeTextWithCoreText({
      text,
      widthPt: column,
      heightPt: 80,
      scale: SCALE,
      fontSize: 16,
      fontWeight: 400,
      colorR: 0,
      colorG: 0,
      colorB: 0,
      colorA: 1,
      textAlign: 'left',
      lineHeight: 24,
      spans: [{ start: text.indexOf('npm'), length: 'npm run reset-project'.length, fontWeight: 600 }],
    });
    if (!bmp) throw new Error('CoreText rasterizer unavailable');
    expect(inkRowRuns(bmp).length).toBe(2);
  });

  test.skipIf(!onMac)('nested Text fontWeight is painted per span', async () => {
    const run = 'llllllllllll';
    const renderInk = async (spanWeight: string | undefined) => {
      const scene: SceneNodeInput = {
        type: 'View',
        style: { width: 300, height: 60, backgroundColor: '#FFFFFF' },
        children: [
          {
            type: 'Text',
            text: run + run,
            style: { fontSize: 16, color: '#000000' },
            children: [
              { type: 'Text', text: run },
              { type: 'Text', text: run, style: spanWeight ? { fontWeight: spanWeight } : {} },
            ],
          },
        ],
      };
      const layout = computeLayout(scene, { x: 0, y: 0, width: 300, height: 60 });
      const { rgba } = await renderSceneWithSkia(layout, { width: 300, height: 60, scale: SCALE });
      let ink = 0;
      for (let i = 0; i < rgba.length; i += 4) ink += 255 - rgba[i]!;
      return ink;
    };
    expect(await renderInk('600')).toBeGreaterThan((await renderInk(undefined)) * 1.1);
  });

  test.skipIf(!onMac)("fontFamily 'System' renders with the system font, as RN iOS does", async () => {
    const render = async (fontFamily: string | undefined) => {
      const scene: SceneNodeInput = {
        type: 'View',
        style: { width: 200, height: 40, backgroundColor: '#FFFFFF' },
        children: [{ type: 'Text', text: 'Explore', style: { fontSize: 10, fontWeight: '500', fontFamily } }],
      };
      const layout = computeLayout(scene, { x: 0, y: 0, width: 200, height: 40 });
      return (await renderSceneWithSkia(layout, { width: 200, height: 40, scale: SCALE })).rgba;
    };
    expect(Buffer.from(await render('System')).equals(Buffer.from(await render(undefined)))).toBe(true);
  });
});
