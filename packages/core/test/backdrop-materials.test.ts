import { describe, expect, test } from 'bun:test';
import { backdropMaterialFor, paintBackdropMaterial } from '../src/backdrop-materials.ts';
import { computeLayout } from '../src/scene.ts';
import { getCanvasKit, renderSceneWithSkia } from '../src/skia-renderer.ts';

type Rgb = [number, number, number];
const W = 200;
const H = 60;
const MARGIN = 40;

/** What a surface over `ground` looks like, by points from its top left corner. */
async function paint(tint: number[], specular: boolean, ground: (x: number, y: number) => Rgb, h = H, sigma = 22) {
  const ck = await getCanvasKit();
  const [width, height] = [W + 2 * MARGIN, h + 2 * MARGIN];
  const surface = ck.MakeSurface(width, height)!;
  const canvas = surface.getCanvas();
  const pixel = new ck.Paint();
  for (let y = 0; y < height; y++) {
    for (let x = 0, from = 0; x < width; x = from) {
      const color = ground(x - MARGIN, y - MARGIN);
      while (from < width && String(ground(from - MARGIN, y - MARGIN)) === String(color)) from++;
      pixel.setColor(ck.Color(...color));
      canvas.drawRect(ck.LTRBRect(x, y, from, y + 1), pixel);
    }
  }
  const [r, g, b, a] = tint as [number, number, number, number];
  const material = backdropMaterialFor([r / 255, g / 255, b / 255, a], specular, W, h);
  if (!material) throw new Error('not a measured material');
  canvas.translate(MARGIN, MARGIN);
  const clip = () => canvas.clipRect(ck.LTRBRect(0, 0, W, h), ck.ClipOp.Intersect, false);
  expect(paintBackdropMaterial(ck, canvas, material, { w: W, h, radius: 0, sigma, corners: null, maskedCorners: 15, clip })).toBe(true);
  const pixels = canvas.readPixels(0, 0, {
    width,
    height,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  }) as Uint8Array;
  pixel.delete();
  surface.delete();
  return (x: number, y: number) => {
    const at = ((y + MARGIN) * width + x + MARGIN) * 4;
    return [...pixels.subarray(at, at + 3)];
  };
}

function expectNear(actual: number[], expected: number[], within: number) {
  actual.forEach((value, i) => expect(Math.abs(value - expected[i]!)).toBeLessThanOrEqual(within));
}

// Every expected color was read from the screen of an iOS 27.2 simulator.
describe('backdrop materials', () => {
  test.each([
    ['dark ultraThin', [66, 66, 66, 0.43], false, [255, 0, 0], [169, 29, 29]],
    ['dark thin', [48, 48, 48, 0.64], false, [128, 64, 32], [85, 52, 35]],
    ['dark regular', [47, 47, 47, 0.82], false, [0, 255, 0], [2, 97, 2]],
    ['light thin', [243, 243, 243, 0.61], false, [255, 0, 0], [254, 141, 141]],
    ['light glass', [254, 254, 254, 0.53], true, [128, 64, 32], [220, 159, 129]],
    ['dark glass', [119, 119, 119, 0.4], true, [64, 64, 64], [89, 89, 89]],
    ['clear glass', [255, 255, 255, 0.2], true, [128, 128, 128], [154, 155, 154]],
    ['blue glass, dark', [0, 145, 255, 0.95], true, [128, 128, 128], [20, 151, 251]],
  ] as const)('%s turns a color into the one on the phone', async (_, tint, specular, ground, shown) => {
    const at = await paint([...tint], specular, () => [...ground] as Rgb);
    expectNear(at(W / 2, H / 2), [...shown], 5);
  });

  test('a material blurs only what is within its bounds, and glass also what is beside it', async () => {
    const whiteAround = (x: number, y: number): Rgb => (y >= 0 && y < H ? [0, 0, 0] : [255, 255, 255]);
    const material = await paint([235, 235, 235, 0.38], false, whiteAround);
    expectNear(material(W / 2, 1), [88, 88, 88], 1);
    const glass = await paint([254, 254, 254, 0.53], true, whiteAround, H, 16.5);
    expectNear(glass(W / 2, 8), [167, 167, 167], 8);
    expectNear(glass(W / 2, H / 2), [141, 141, 141], 4);
  });

  test('large glass is darker and casts a shadow, small glass does neither', async () => {
    const grey = (): Rgb => [128, 128, 128];
    const small = await paint([119, 119, 119, 0.4], true, grey, 44, 16.5);
    const large = await paint([119, 119, 119, 0.4], true, grey, 180, 16.5);
    expectNear(small(W / 2, 22), [134, 134, 134], 2);
    expectNear(large(W / 2, 90), [116, 116, 116], 2);
    expectNear(small(-8, 22), [128, 128, 128], 0);
    expectNear(large(-2, 90), [117, 117, 117], 3);
  });

  test('other tints are not taken for a material', () => {
    expect(backdropMaterialFor([1, 1, 1, 0.35], false, 100, 100)).toBeNull();
    expect(backdropMaterialFor([0, 0.5, 1, 0.5], true, 100, 100)).toBeNull();
  });
});

// What CoreText draws, as shares of the ground and of its luma and levels added, read from an iOS 27.2 simulator.
test.skipIf(process.platform !== 'darwin').each([
  ['a light bar', { backdropBlurSigma: 12, backdropTint: 'rgba(255, 255, 255, 0.8)' }, [2, -1.485, 8.5]],
  ['light glass', { backdropBlurSigma: 16.5, backdropTint: 'rgba(254, 254, 254, 0.53)', glassSpecularOpacity: 0.42 }, [1, 0, -102]],
])('secondary text on %s', async (_name, surface, [own, luma, add]) => {
  const block = { type: 'Text', text: '\u2588\u2588\u2588', style: { width: 120, height: 40, fontSize: 32, color: 'rgba(60, 60, 67, 0.6)' } };
  const scene = {
    type: 'View',
    style: { width: 240, height: 120, backgroundColor: 'rgb(200, 180, 220)' },
    children: [{ type: 'View', style: { width: 240, height: 60, ...surface }, children: [block] }],
  };
  const root = computeLayout(scene as Parameters<typeof computeLayout>[0], { x: 0, y: 0, width: 240, height: 120 });
  const { rgba } = await renderSceneWithSkia(root, { width: 240, height: 120, scale: 1 });
  const at = (x: number, y: number) => [...rgba.subarray((y * 240 + x) * 4, (y * 240 + x) * 4 + 3)];
  const ground = at(200, 20);
  const level = 0.2126 * ground[0]! + 0.7152 * ground[1]! + 0.0722 * ground[2]!;
  expectNear(at(25, 20), ground.map((value) => own! * value + luma! * level + add!), 2);
});
