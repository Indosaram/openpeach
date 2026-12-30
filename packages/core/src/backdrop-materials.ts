/**
 * How Apple's materials and glass change what is behind them, read from the screen of an iOS 27.2 simulator
 * (iPhone 17 Pro) over 17 greys, 16 colours and a black and white edge, light and dark.
 *
 * A colour `c` with the BT.709 luma `L` becomes `tone(L) + chroma * (c - L)`: within 2 of 255 for materials and 9
 * for glass. A scene names the row by its tint, which is the straight line closest to the row's tone, so that a
 * painter without these rows still comes close.
 *
 * `packages/web/public/compositor-worker.js` holds a copy of this file, kept equal by `packages/web/test/compositor-backdrop-materials.test.ts`.
 */
import type { CanvasKit, Canvas, Image as SkImage, Paint, Path as SkPath, RuntimeEffect } from 'canvaskit-wasm';

export interface BackdropMaterial {
  /** 0..255 for a luma of 0, 1/16 ... 1. */
  tone: readonly number[];
  chroma: number;
  /**
   * How much of the unblurred ground shows where it is lighter than the blurred one, and where it is darker.
   * Materials show none. This describes the edge within 2 of 255.
   */
  sharp: readonly [lighter: number, darker: number];
  /** Whether only the ground within the bounds counts, as for materials. Glass also takes in what is beside it. */
  inBounds: boolean;
  /** The light along the top and bottom of glass. Materials have none. */
  rim?: GlassRim;
  /** What tinted glass adds per channel, 0..1: `at black + luma * by luma`. */
  tint?: { base: readonly number[]; byLuma: readonly number[] };
}

export interface GlassRim {
  /** 0..255 of light in the outermost third of a point, on glass that is black, three fifths white and white. */
  light: readonly [onBlack: number, onGrey: number, onWhite: number];
  /** How much of the light is white. The rest has the hue of the glass. */
  white: number;
  /** Opacity of the shadow under glass of at least `SHADOW_FULL` points; smaller glass has less, or none. */
  shadow: number;
  /** How dark the contact line is along the top and bottom, as a share of the one along the sides. */
  shade: number;
  /** How much the contact line along the sides takes from a black ground, and how much less from a white one. */
  contact: readonly [onBlack: number, lessOnWhite: number];
}

interface Row extends BackdropMaterial {
  match: readonly [level: number, alpha: number];
  specular: boolean;
  /** What a surface of at least `LARGE_GLASS` points across does, where it differs. */
  large?: Pick<BackdropMaterial, 'tone' | 'sharp'>;
}

/** Glass changes from its small to its large look between these lengths of the shorter side, in points. */
const SMALL_GLASS = 60;
const LARGE_GLASS = 118;

const NONE = [0, 0] as const;
/**
 * Read beside bar buttons, a tab bar, an alert and a sheet over black, grey and white in an iOS 27.2 simulator. In light mode the
 * contact line takes about 76 of 255 from any ground, within 9; in dark mode a share of 0.6 to 0.75.
 */
const LIGHT_CONTACT = [0.9, 0.59] as const;
const DARK_CONTACT = [0.6, 0] as const;
const LIGHT_RIM: GlassRim = { light: [57, 40, 10], white: 0.34, shade: 0.32, shadow: 0.11, contact: LIGHT_CONTACT };
const DARK_RIM: GlassRim = { light: [62, 39, 24], white: 0.34, shade: 0, shadow: 0.17, contact: DARK_CONTACT };
const SMALL_LIGHT_GLASS = [133, 141, 149, 157, 164, 172, 180, 188, 195, 202, 210, 217, 225, 232, 239, 246, 253] as const;
const LARGE_DARK_GLASS = {
  tone: [32, 45, 58, 70, 82, 92, 102, 109, 116, 121, 125, 127, 129, 129, 128, 125, 122],
  sharp: [0, 0.22],
} as const;

const ROWS: readonly Row[] = [
  // light ultraThin
  { match: [235, 0.38], specular: false, inBounds: true, chroma: 0.55, sharp: NONE,
    tone: [88, 99, 109, 120, 130, 140, 150, 160, 170, 180, 190, 199, 209, 218, 227, 236, 245] },
  // light thin
  { match: [243, 0.61], specular: false, inBounds: true, chroma: 0.54, sharp: NONE,
    tone: [142, 151, 159, 167, 175, 182, 189, 195, 201, 206, 212, 218, 223, 228, 234, 239, 245] },
  // light regular
  { match: [248, 0.79], specular: false, inBounds: true, chroma: 0.37, sharp: NONE,
    tone: [197, 199, 201, 204, 208, 212, 216, 220, 224, 228, 231, 235, 238, 241, 243, 244, 245] },
  // light thick, ultraThick
  { match: [247, 0.94], specular: false, inBounds: true, chroma: 0.18, sharp: NONE,
    tone: [233, 234, 234, 235, 236, 238, 239, 241, 242, 243, 244, 245, 246, 246, 246, 246, 245] },
  // light bar
  { match: [255, 0.8], specular: false, inBounds: true, chroma: 0.27, sharp: NONE,
    tone: [178, 186, 194, 202, 210, 218, 226, 233, 239, 245, 249, 253, 255, 255, 254, 251, 247] },
  // dark ultraThin
  { match: [66, 0.43], specular: false, inBounds: true, chroma: 0.55, sharp: NONE,
    tone: [31, 39, 47, 55, 64, 73, 82, 91, 100, 109, 118, 128, 137, 147, 157, 167, 177] },
  // dark thin
  { match: [48, 0.64], specular: false, inBounds: true, chroma: 0.54, sharp: NONE,
    tone: [31, 37, 43, 49, 55, 60, 65, 70, 76, 81, 86, 92, 98, 104, 110, 117, 125] },
  // dark regular
  { match: [47, 0.82], specular: false, inBounds: true, chroma: 0.38, sharp: NONE,
    tone: [31, 38, 44, 49, 53, 56, 59, 62, 64, 66, 68, 69, 71, 74, 76, 79, 83] },
  // dark thick, ultraThick
  { match: [37, 0.98], specular: false, inBounds: true, chroma: 0.18, sharp: NONE,
    tone: [31, 34, 36, 38, 39, 40, 41, 42, 42, 42, 42, 41, 41, 40, 39, 38, 37] },
  // dark bar
  { match: [49, 0.78], specular: false, inBounds: true, chroma: 0.5, sharp: NONE,
    tone: [18, 31, 42, 51, 59, 64, 69, 72, 74, 76, 77, 78, 79, 80, 81, 84, 87] },
  // The selected tab, on what the glass of the tab bar shows. Read over black, grey and white screens in both modes; the
  // chroma is that of the dark tab bar in the capture 14-weather-composite.
  { match: [0, 0.07], specular: false, inBounds: true, chroma: 1.1, sharp: NONE,
    tone: [0, 0, 0, 1, 19, 37, 55, 73, 91, 109, 128, 146, 164, 182, 200, 218, 237] },
  { match: [0, 0.26], specular: false, inBounds: true, chroma: 1.1, sharp: NONE,
    tone: [0, 0, 10, 24, 38, 52, 66, 80, 94, 108, 122, 136, 150, 164, 178, 192, 206] },
  // light glass
  { match: [254, 0.53], specular: true, inBounds: false, rim: LIGHT_RIM, chroma: 0.95, sharp: [0.56, 0.06],
    tone: SMALL_LIGHT_GLASS,
    large: {
      tone: [135, 144, 152, 161, 169, 178, 186, 194, 202, 209, 216, 223, 230, 237, 243, 249, 254],
      sharp: [0.34, 0.08],
    } },
  // A sheet of half height in light mode, which stays as light as small glass. In dark mode it is within 4 of large glass.
  { match: [255, 0.52], specular: true, inBounds: false, rim: { ...LIGHT_RIM, white: 0 }, chroma: 0.95, sharp: [0.56, 0.06],
    tone: SMALL_LIGHT_GLASS },
  // dark glass
  { match: [119, 0.4], specular: true, inBounds: false, rim: DARK_RIM, chroma: 1.13, sharp: [0.1, 0.46],
    tone: [32, 47, 62, 76, 89, 102, 113, 124, 134, 143, 151, 159, 166, 172, 177, 181, 185],
    large: LARGE_DARK_GLASS },
  // clear glass
  { match: [255, 0.2], specular: true, inBounds: false, rim: { light: [85, 153, 0], white: 1, shade: 0, shadow: 0, contact: DARK_CONTACT }, chroma: 1.06, sharp: NONE,
    tone: [32, 47, 62, 78, 93, 108, 124, 139, 154, 168, 184, 199, 214, 230, 245, 255, 255] },
];

/**
 * Glass with a colour `t` shows `t * (a + b * L) + c * L + d`: the plane closest to blue, red and green glass over
 * eight grounds, with a mean error of 6 of 255 in light mode and 4 in dark mode. The alpha tells the modes apart.
 */
const TINTED = [
  { alpha: 0.9, a: 0.932, b: 0.053, c: 0.088, d: -0.091, rim: { light: [98, 98, 0], white: 0.14, shade: 0.32, shadow: 0.11, contact: LIGHT_CONTACT }, sharp: [0.56, 0.06] },
  { alpha: 0.95, a: 0.991, b: -0.167, c: 0.152, d: 0.005, rim: { light: [82, 82, 0], white: 0.14, shade: 0, shadow: 0.17, contact: DARK_CONTACT }, sharp: [0.1, 0.46] },
] as const;
const NO_TONE: readonly number[] = new Array(17).fill(0);
const same = (alpha: number, other: number) => Math.abs(alpha - other) < 0.004;

/** The measured material a tint (0..1 each) stands for, or null for any other tint. */
export function backdropMaterialFor(
  tint: ArrayLike<number>,
  specular: boolean,
  width: number,
  height: number
): BackdropMaterial | null {
  const color = [tint[0]!, tint[1]!, tint[2]!];
  if (specular && Math.max(...color) - Math.min(...color) > 0.15) {
    const law = TINTED.find((candidate) => same(tint[3]!, candidate.alpha));
    if (!law) return null;
    const { a, b, c, d, sharp, rim } = law;
    return { tone: NO_TONE, chroma: 0, sharp, inBounds: false, rim, tint: { base: color.map((t) => t * a + d), byLuma: color.map((t) => t * b + c) } };
  }
  const row = ROWS.find(
    ({ match, ...candidate }) =>
      candidate.specular === specular &&
      same(tint[3]!, match[1]) &&
      color.every((channel) => Math.abs(channel * 255 - match[0]) < 0.6)
  );
  if (!row?.large) return row ?? null;
  const { tone, sharp, large, chroma, inBounds, rim } = row;
  const share = Math.min(1, Math.max(0, (Math.min(width, height) - SMALL_GLASS) / (LARGE_GLASS - SMALL_GLASS)));
  const between = (small: number, big: number) => small + (big - small) * share;
  return {
    chroma,
    inBounds,
    rim,
    tone: tone.map((value, i) => between(value, large.tone[i]!)),
    sharp: [between(sharp[0], large.sharp[0]), between(sharp[1], large.sharp[1])],
  };
}

/**
 * Skia shader that is opaque in a rectangle of `size` and clear around it, for materials that count only
 * the ground within their bounds: there, a white ground beside a material leaves a black one behind it black.
 */
const BACKDROP_BOUNDS_SHADER = `
uniform float2 size;
half4 main(float2 at) {
  return half4(at.x >= 0 && at.y >= 0 && at.x <= size.x && at.y <= size.y ? 1 : 0);
}`;

/**
 * Skia blender for a `BackdropMaterial` that puts the blurred ground on the ground itself. The blur fades towards
 * the bounds, and dividing by its alpha brings back the mean of what is within them, as the simulator shows it.
 */
const BACKDROP_MATERIAL_BLENDER = `
uniform float tone[17];
uniform float chroma;
uniform float2 sharp;
uniform float3 base;
uniform float3 byLuma;
float3 shown(float3 ground) {
  float luma = dot(ground, float3(0.2126, 0.7152, 0.0722));
  float value = tone[0];
  for (int i = 0; i < 16; i++) {
    value += (tone[i + 1] - tone[i]) * clamp(luma * 16 - float(i), 0, 1);
  }
  return clamp(value + chroma * (ground - luma) + base + byLuma * luma, 0, 1);
}
half4 main(half4 src, half4 dst) {
  if (src.a <= 0) return dst;
  float3 blurred = shown(float3(src.rgb / src.a));
  float3 step = dst.a > 0 ? shown(float3(dst.rgb / dst.a)) - blurred : float3(0);
  return half4(half3(blurred + max(step, 0) * sharp.x + min(step, 0) * sharp.y), 1);
}`;

const ZEROS = [0, 0, 0] as const;

const backdropMaterialUniforms = ({ tone, chroma, sharp, tint }: BackdropMaterial): number[] => [
  ...tone.map((value) => value / 255),
  chroma,
  ...sharp,
  ...(tint?.base ?? ZEROS),
  ...(tint?.byLuma ?? ZEROS),
];

/** The blur of the shadow under glass and how far down it lies, in points: within 2 of 255 up to 40 points around glass of 386 by 447. */
const GLASS_SHADOW = { sigma: 16, offsetY: 8 } as const;
const SHADOW_NONE = 62;
const SHADOW_FULL = 156;

/** Opacity of the shadow under glass of this size, read at the edges of glass 70, 100, 130 and 260 points high. */
const glassShadowOpacity = (rim: GlassRim, width: number, height: number): number =>
  rim.shadow * Math.min(1, Math.max(0, (Math.min(width, height) - SHADOW_NONE) / (SHADOW_FULL - SHADOW_NONE)));

/** Points of a corner's outline that `GLASS_RIM_SHADER` takes: its ends lie far along the two sides. */
const GLASS_RIM_POINTS = 18;

/**
 * Skia shader for the rim of glass, by the distance to its outline in points. `corner` is the outline of one corner,
 * from the vertical to the horizontal side, as insets from the corner of the bounds; the others mirror it. Red is the
 * share of the rim's light inside: bright over the first point and fading over the next few. Green is how much darker
 * the ground gets in the two thirds of a point outside. Light belongs to edges that face up or down, shade to sides.
 */
const GLASS_RIM_SHADER = `
uniform float2 size;
uniform float shade;
uniform float2 square;
uniform float2 corner[${GLASS_RIM_POINTS}];
half4 main(float2 at) {
  float2 inset = size * 0.5 - abs(at - size * 0.5);
  float inside = 1e6;
  float2 facing = float2(0, 1);
  float cut = at.y < size.y * 0.5 ? square.x : square.y;
  if (cut > 0) {
    inside = min(inset.x, inset.y);
    facing = inset.x < inset.y ? float2(1, 0) : float2(0, 1);
  } else for (int i = 0; i < ${GLASS_RIM_POINTS - 1}; i++) {
    float2 edge = corner[i + 1] - corner[i];
    float2 from = inset - corner[i];
    float2 away = from - edge * clamp(dot(from, edge) / dot(edge, edge), 0, 1);
    float distance = length(away);
    if (distance < abs(inside)) {
      inside = from.y * edge.x - from.x * edge.y < 0 ? -distance : distance;
      facing = abs(normalize(float2(-edge.y, edge.x)));
    }
  }
  // The contact line is darkest a sixth of a point outside, and the light ends where it begins. Both fade over a pixel.
  float covered = clamp(inside * 3 + 0.5, 0, 1);
  float dark = min(1 - covered, clamp(1.25 + inside * 1.5, 0, 1)) * mix(shade, 1, facing.x);
  float depth = max(inside, 0);
  float light = 0.82 * max(0, 1 - depth / 1.15) + 0.33 * exp(-0.468 * depth);
  // Measured around a corner: half of the light is left a few degrees from the straight edge, an eighth on the side.
  light *= 0.13 + 0.4 * sqrt(facing.y) + 0.47 * max(0, 1 - facing.x / 0.052);
  // The top of a sheet, whose corners are cut by the view around it, has about half the light in the outermost third.
  light *= 1 - 0.45 * cut * clamp(1.5 - depth * 3, 0, 1);
  return half4(light * covered, dark, 0, 1);
}`;

/**
 * Skia blender that puts the light and shade of `GLASS_RIM_SHADER` on glass. As measured, shade takes half as much of the hue as of the luma.
 */
const GLASS_RIM_BLENDER = `
uniform float3 light;
uniform float white;
uniform float2 contact;
uniform float tinted;
half4 main(half4 src, half4 dst) {
  if (dst.a <= 0) return dst;
  float3 glass = float3(dst.rgb / dst.a);
  float luma = dot(glass, float3(0.2126, 0.7152, 0.0722));
  float whole = max(mix(luma, max(max(glass.r, glass.g), glass.b), tinted), 0.001);
  float3 level = mix(float3(luma), glass, white);
  float3 strength = mix(float3(light.x), float3(light.y), min(level / 0.6, 1));
  strength = mix(strength, float3(light.z), max((level - 0.6) / 0.4, 0));
  float3 lit = glass + float(src.r) * strength * mix(glass / whole, float3(1), white);
  float shade = float(src.g) * (contact.x - contact.y * luma);
  lit = lit * (1 - shade) + (glass - luma) * shade * 0.5;
  return half4(half3(clamp(lit, 0, 1)) * dst.a, dst.a);
}`;

type MaterialEffects = Record<'bounds' | 'blender' | 'rim' | 'rimBlender', RuntimeEffect>;
let materialEffects: MaterialEffects | null | undefined;

/** The compiled programs, or null where CanvasKit was built without runtime effects. */
function backdropMaterialEffects(ck: CanvasKit): MaterialEffects | null {
  if (materialEffects === undefined) {
    const make = ck.rt_effect ? ck.RuntimeEffect : null;
    const bounds = make?.Make(BACKDROP_BOUNDS_SHADER);
    const blender = make?.MakeForBlender(BACKDROP_MATERIAL_BLENDER);
    const rim = make?.Make(GLASS_RIM_SHADER);
    const rimBlender = make?.MakeForBlender(GLASS_RIM_BLENDER);
    materialEffects = bounds && blender && rim && rimBlender ? { bounds, blender, rim, rimBlender } : null;
  }
  return materialEffects;
}

interface BackdropShape {
  w: number;
  h: number;
  radius: number;
  /** Blur in points. */
  sigma: number;
  /** The outline if its corners are continuous; without it they are arcs. */
  corners: SkPath | null;
  /** The round corners, as `CACornerMask` counts them. Glass draws its shadow and contact line only if all are. */
  maskedCorners: number;
  /** Clips the canvas to the shape. */
  clip: () => void;
  /** The size in pixels of a canvas that is a bitmap without layers open: its pixels can be read and are the ground. */
  bitmapSize?: { width: number; height: number } | null;
}

/** The outline of a corner as `GLASS_RIM_SHADER` takes it. */
function glassCornerOutline({ w, h, radius, corners }: BackdropShape): number[] {
  const far = Math.max(w, h) + 2;
  const steps = GLASS_RIM_POINTS - 3;
  const points = [0, far];
  const add = (x: number, y: number) => points.push(w - x, h - y);
  if (corners) {
    // A move and a line to the corner, then three curves around it: `continuousRoundedRectCommands`.
    const cmds = corners.toCmds();
    let [x, y] = [cmds[4]!, cmds[5]!];
    add(x, y);
    for (let at = 6; at < 6 + 3 * 7; at += 7) {
      const [ax, ay, bx, by, ex, ey] = cmds.slice(at + 1, at + 7) as unknown as number[];
      for (let i = 3; i <= steps; i += 3) {
        const t = i / steps;
        const [p, q, r, s] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
        add(p * x + q * ax! + r * bx! + s * ex!, p * y + q * ay! + r * by! + s * ey!);
      }
      [x, y] = [ex!, ey!];
    }
  } else {
    for (let i = 0; i <= steps; i++) {
      const angle = ((i / steps) * Math.PI) / 2;
      add(w - radius * (1 - Math.cos(angle)), h - radius * (1 - Math.sin(angle)));
    }
  }
  points.push(far, 0);
  return points;
}

/**
 * Draws the shadow of glass around its outline with the color of `paint`. The blur is kept as an image of a pixel per
 * point, which is a sixteenth of the blur: blurring the outline anew takes a GPU longer than all else about glass.
 */
function drawShadow(ck: CanvasKit, canvas: Canvas, { w, h, radius, corners }: BackdropShape, paint: Paint): void {
  const path = corners ?? new ck.PathBuilder().addRRect(ck.RRectXY(ck.LTRBRect(0, 0, w, h), radius, radius)).detachAndDelete();
  const reach = 3 * GLASS_SHADOW.sigma;
  const blurred = keptShadow(ck, [w, h, radius, corners !== null].join(), Math.ceil(w) + 2 * reach, Math.ceil(h) + 2 * reach, (to) => {
    const blur = ck.MaskFilter.MakeBlur(ck.BlurStyle.Normal, GLASS_SHADOW.sigma, true);
    const black = new ck.Paint();
    black.setAntiAlias(true);
    black.setMaskFilter(blur);
    to.translate(reach, reach);
    to.drawPath(path, black);
    black.delete();
    blur.delete();
  });
  canvas.save();
  canvas.clipPath(path, ck.ClipOp.Difference, true);
  if (blurred) canvas.drawImageOptions(blurred, -reach, GLASS_SHADOW.offsetY - reach, ck.FilterMode.Linear, ck.MipmapMode.None, paint);
  canvas.restore();
  if (path !== corners) path.delete();
}

/** Images of shadows, the last used at the end. */
const shadowImages = new Map<string, SkImage>();
const SHADOWS_KEPT = 24;

function keptShadow(ck: CanvasKit, key: string, width: number, height: number, draw: (canvas: Canvas) => void): SkImage | null {
  let image = shadowImages.get(key);
  if (!image) {
    const surface = ck.MakeSurface(width, height);
    if (!surface) return null;
    draw(surface.getCanvas());
    image = surface.makeImageSnapshot();
    surface.delete();
    const oldest = shadowImages.keys().next().value;
    if (shadowImages.size >= SHADOWS_KEPT && oldest !== undefined) {
      shadowImages.get(oldest)!.delete();
      shadowImages.delete(oldest);
    }
  }
  shadowImages.delete(key);
  shadowImages.set(key, image);
  return image;
}

/** The opaque shadow in the pixels of a bitmap, and how many of them it reaches out of the outline. */
function shadowOnBitmap(ck: CanvasKit, { device, scale }: BitmapUnder, shape: BackdropShape) {
  const [x, y] = [device.left - Math.floor(device.left), device.top - Math.floor(device.top)];
  const reach = Math.ceil((3 * GLASS_SHADOW.sigma + GLASS_SHADOW.offsetY) * scale);
  const key = ['bitmap', scale, x, y, shape.w, shape.h, shape.radius, shape.corners !== null].join();
  const image = keptShadow(ck, key, Math.ceil(shape.w * scale) + 1 + 2 * reach, Math.ceil(shape.h * scale) + 1 + 2 * reach, (canvas) => {
    canvas.translate(x + reach, y + reach);
    canvas.scale(scale, scale);
    const black = new ck.Paint();
    drawShadow(ck, canvas, shape, black);
    black.delete();
  });
  return image && { image, reach };
}

/** How far into glass its rim is seen, in points. */
const RIM_REACH = 14;

interface PixelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The pixels of a bitmap canvas around a shape, for materials without the general filters, which are slow without a GPU. */
interface BitmapUnder {
  canvas: Canvas;
  scale: number;
  /** The shape on the canvas, and the pixels it touches there. */
  device: PixelRect;
  out: PixelRect;
  whole: PixelRect;
}

const overlap = (a: PixelRect, b: PixelRect): PixelRect => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

/** Null where the shape is turned, not on the canvas, or blurred too little for cells. */
function bitmapUnder(canvas: Canvas, { w, h, sigma, bitmapSize }: BackdropShape): BitmapUnder | null {
  if (!bitmapSize) return null;
  const [scale, skewX, x, skewY, scaleY, y] = canvas.getTotalMatrix() as unknown as number[];
  if (skewX || skewY || !(scale! > 0) || Math.abs(scale! - scaleY!) > 1e-4 || sigma * scale! < CELLS_PER_BLUR) return null;
  const device = { left: x!, top: y!, right: x! + w * scale!, bottom: y! + h * scale! };
  const whole = { left: 0, top: 0, right: bitmapSize.width, bottom: bitmapSize.height };
  const out = overlap({ left: Math.floor(device.left), top: Math.floor(device.top), right: Math.ceil(device.right), bottom: Math.ceil(device.bottom) }, whole);
  return out.right > out.left && out.bottom > out.top ? { canvas, scale: scale!, device, out, whole } : null;
}

const pixelInfo = (ck: CanvasKit, { left, top, right, bottom }: PixelRect) => ({
  width: right - left,
  height: bottom - top,
  colorType: ck.ColorType.RGBA_8888,
  alphaType: ck.AlphaType.Premul,
  colorSpace: ck.ColorSpace.SRGB,
});

function readPixels(ck: CanvasKit, canvas: Canvas, rect: PixelRect): Uint8Array {
  const pixels = canvas.readPixels(rect.left, rect.top, pixelInfo(ck, rect));
  if (!(pixels instanceof Uint8Array)) throw new Error('a bitmap canvas could not be read');
  return pixels;
}

function drawPixels(canvas: Canvas, { scale, device }: BitmapUnder, image: SkImage, at: PixelRect, clip?: () => void): void {
  canvas.save();
  clip?.();
  canvas.scale(1 / scale, 1 / scale);
  canvas.drawImage(image, at.left - device.left, at.top - device.top);
  canvas.restore();
}

/** The ground is averaged into cells of this share of the blur, blurred there and enlarged. */
const CELLS_PER_BLUR = 8;

const TONE_STEPS = 2048;

/** One line of `materialImage`: `line` is the blurred ground in cells, `firsts` and `parts` where each pixel lies between them. */
function showLine(
  pixels: Uint8Array,
  to: number,
  ground: Uint8Array,
  at: number,
  line: Float32Array,
  firsts: Int32Array,
  parts: Float32Array,
  tone: Float32Array,
  { chroma, sharp, tint }: BackdropMaterial
): void {
  const [baseR, baseG, baseB] = tint?.base ?? ZEROS;
  const [lumaR, lumaG, lumaB] = tint?.byLuma ?? ZEROS;
  const [lighter, darker] = sharp;
  const hasSharp = lighter > 0 || darker > 0;
  const unit = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
  const wide = firsts.length;
  for (let x = 0; x < wide; x++, to += 4, at += 4) {
    const i = firsts[x]!;
    const along = parts[x]!;
    let r = line[i]! + (line[i + 4]! - line[i]!) * along;
    let g = line[i + 1]! + (line[i + 5]! - line[i + 1]!) * along;
    let b = line[i + 2]! + (line[i + 6]! - line[i + 2]!) * along;
    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let value = tone[(unit(luma) * TONE_STEPS + 0.5) | 0]! - chroma * luma;
    r = unit(value + chroma * r + baseR! + lumaR! * luma);
    g = unit(value + chroma * g + baseG! + lumaG! * luma);
    b = unit(value + chroma * b + baseB! + lumaB! * luma);
    if (hasSharp) {
      const groundR = ground[at]! / 255;
      const groundG = ground[at + 1]! / 255;
      const groundB = ground[at + 2]! / 255;
      luma = 0.2126 * groundR + 0.7152 * groundG + 0.0722 * groundB;
      value = tone[(unit(luma) * TONE_STEPS + 0.5) | 0]! - chroma * luma;
      const stepR = unit(value + chroma * groundR + baseR! + lumaR! * luma) - r;
      const stepG = unit(value + chroma * groundG + baseG! + lumaG! * luma) - g;
      const stepB = unit(value + chroma * groundB + baseB! + lumaB! * luma) - b;
      r += stepR * (stepR > 0 ? lighter : darker);
      g += stepG * (stepG > 0 ? lighter : darker);
      b += stepB * (stepB > 0 ? lighter : darker);
    }
    pixels[to] = r * 255 + 0.5;
    pixels[to + 1] = g * 255 + 0.5;
    pixels[to + 2] = b * 255 + 0.5;
    pixels[to + 3] = 255;
  }
}

/** What `BACKDROP_MATERIAL_BLENDER` draws, by the method of `paintBackdropMaterialRaster` in native/compositor/op_backdrop_materials.h. */
function materialImage(ck: CanvasKit, bitmap: BitmapUnder, material: BackdropMaterial, blur: number): SkImage {
  const { out, whole, device } = bitmap;
  const sigma = blur * bitmap.scale;
  const cell = Math.floor(sigma / CELLS_PER_BLUR);
  const reach = Math.ceil(3 * sigma);
  let source = { left: Math.round(device.left), top: Math.round(device.top), right: Math.round(device.right), bottom: Math.round(device.bottom) };
  if (material.inBounds) source = overlap(source, whole);
  else source = { left: source.left - reach, top: source.top - reach, right: source.right + reach, bottom: source.bottom + reach };
  const seen = overlap({ left: Math.min(source.left, out.left), top: Math.min(source.top, out.top), right: Math.max(source.right, out.right), bottom: Math.max(source.bottom, out.bottom) }, whole);
  const ground = readPixels(ck, bitmap.canvas, seen);
  const stride = (seen.right - seen.left) * 4;
  const index = (x: number, y: number) => (y - seen.top) * stride + (x - seen.left) * 4;

  const margin = Math.floor(reach / cell) + 1; // what the averages carry out of the source and back
  const [originX, originY] = [source.left - margin * cell, source.top - margin * cell];
  const cols = Math.ceil((source.right - source.left) / cell) + 2 * margin;
  const rows = Math.ceil((source.bottom - source.top) / cell) + 2 * margin;
  const cells = new Float32Array(cols * rows * 4);
  for (let row = margin; row < rows - margin; row++) {
    const top = originY + row * cell;
    const cellH = Math.min(cell, source.bottom - top);
    // Outside of the canvas Skia repeats its outermost pixels.
    const y0 = Math.min(Math.max(top, 0), whole.bottom - 1);
    const y1 = Math.min(Math.max(top + cellH, y0 + 1), whole.bottom);
    for (let col = margin; col < cols - margin; col++) {
      const left = originX + col * cell;
      const cellW = Math.min(cell, source.right - left);
      const x0 = Math.min(Math.max(left, 0), whole.right - 1);
      const x1 = Math.min(Math.max(left + cellW, x0 + 1), whole.right);
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0; y < y1; y++) {
        const end = index(x1, y);
        for (let i = index(x0, y); i < end; i += 4) {
          r += ground[i]!;
          g += ground[i + 1]!;
          b += ground[i + 2]!;
        }
      }
      const covered = (cellW * cellH) / (cell * cell);
      const share = covered / (255 * (x1 - x0) * (y1 - y0));
      cells.set([r * share, g * share, b * share, covered], (row * cols + col) * 4);
    }
  }

  // Skia's raster blur: three running averages this wide on each axis, less what the cells and enlarging blur themselves.
  const width = Math.floor((sigma * 3 * Math.sqrt(2 * Math.PI)) / 4 + 0.5) / cell;
  const half = Math.sqrt(width * width - 1) / 2;
  const average = (lines: number, length: number, lineStep: number, step: number) => {
    const sums = new Float64Array((length + 1) * 4);
    for (let line = 0; line < lines; line++) {
      for (let pass = 0; pass < 3; pass++) {
        for (let at = 0; at < length * 4; at++) sums[at + 4] = sums[at]! + cells[line * lineStep + (at >> 2) * step + (at & 3)]!;
        for (let at = 0; at < length; at++) {
          const a = Math.min(Math.max(at + 0.5 - half, 0), length);
          const b = Math.min(Math.max(at + 0.5 + half, 0), length);
          const low = Math.min(Math.floor(a), length - 1);
          const high = Math.min(Math.floor(b), length - 1);
          for (let i = 0; i < 4; i++) {
            const from = low * 4 + i;
            const to = high * 4 + i;
            const sum = sums[to]! + (sums[to + 4]! - sums[to]!) * (b - high) - sums[from]! - (sums[from + 4]! - sums[from]!) * (a - low);
            cells[line * lineStep + at * step + i] = sum / (2 * half);
          }
        }
      }
    }
  };
  average(rows, cols, cols * 4, 4);
  average(cols, rows, 4, cols * 4);
  for (let i = 0; i < cells.length; i += 4) {
    const share = cells[i + 3]! > 1e-4 ? 1 / cells[i + 3]! : 0;
    for (let c = 0; c < 3; c++) cells[i + c]! *= share;
  }

    const tone = Float32Array.from({ length: TONE_STEPS + 1 }, (_, i) => {
    const at = (i * 16) / TONE_STEPS;
    const from = Math.min(Math.floor(at), 15);
    return (material.tone[from]! + (material.tone[from + 1]! - material.tone[from]!) * (at - from)) / 255;
  });
  const place = (at: number, origin: number, count: number): [number, number] => {
    const f = Math.min(Math.max((at - origin + 0.5) / cell - 0.5, 0), count - 1);
    const low = Math.min(Math.floor(f), count - 2);
    return [low, f - low];
  };
  const wide = out.right - out.left;
  const firsts = new Int32Array(wide);
  const parts = new Float32Array(wide);
  for (let i = 0; i < wide; i++) {
    const [first, part] = place(out.left + i, originX, cols);
    firsts[i] = first * 4;
    parts[i] = part;
  }
  const pixels = new Uint8Array(wide * (out.bottom - out.top) * 4);
  const line = new Float32Array(cols * 4);
  for (let y = out.top; y < out.bottom; y++) {
    const [row, down] = place(y, originY, rows);
    for (let i = 0; i < line.length; i++) {
      const above = cells[row * line.length + i]!;
      line[i] = above + (cells[(row + 1) * line.length + i]! - above) * down;
    }
    showLine(pixels, (y - out.top) * wide * 4, ground, index(out.left, y), line, firsts, parts, tone, material);
  }
  return imageOf(ck, pixels, out);
}

function imageOf(ck: CanvasKit, pixels: Uint8Array, rect: PixelRect): SkImage {
  const image = ck.MakeImage(pixelInfo(ck, rect), pixels, (rect.right - rect.left) * 4);
  if (!image) throw new Error('no image for the pixels of a material');
  return image;
}

/** The parts of the canvas that a rim can change: the top and bottom with the corners, and what is left of the sides. */
function rimStrips({ device, scale, whole }: BitmapUnder, { radius }: BackdropShape): PixelRect[] {
  const all = { left: Math.floor(device.left - scale), top: Math.floor(device.top - scale), right: Math.ceil(device.right + scale), bottom: Math.ceil(device.bottom + scale) };
  const corner = Math.min(Math.ceil((RIM_REACH + 1 + 1.528665 * radius) * scale), Math.ceil((all.bottom - all.top) / 2));
  const side = Math.min(Math.ceil((RIM_REACH + 1) * scale), Math.ceil((all.right - all.left) / 2));
  const [low, high] = [all.top + corner, Math.max(all.bottom - corner, all.top + corner)];
  return [
    { ...all, bottom: low },
    { ...all, top: high },
    { ...all, top: low, bottom: high, right: all.left + side },
    { ...all, top: low, bottom: high, left: all.right - side },
  ]
    .map((strip) => overlap(strip, whole))
    .filter((strip) => strip.right > strip.left && strip.bottom > strip.top);
}

/** The share of light and shade that `rimShares` keeps: the light goes up to 1.15, which a byte cannot hold. */
const RIM_SHARE = 0.85;

/** Light and shade of the strips of rims, which depend on nothing behind the glass, by outline and place. As many as a screen of glass has. */
const rimShares = new Map<string, Float32Array>();
const RIM_STRIPS_KEPT = 48;

function rimSharesOf(ck: CanvasKit, { device, scale }: BitmapUnder, edge: Paint, outline: number[], strip: PixelRect): Float32Array | null {
  const [x, y, width, height] = [device.left - strip.left, device.top - strip.top, strip.right - strip.left, strip.bottom - strip.top];
  const key = [scale, x, y, width, height, ...outline].join();
  let shares = rimShares.get(key);
  if (!shares) {
    const surface = ck.MakeSurface(width, height);
    if (!surface) return null;
    const canvas = surface.getCanvas();
    canvas.translate(x, y);
    canvas.scale(scale, scale);
    const paint = edge.copy();
    const fit = ck.ColorFilter.MakeMatrix([RIM_SHARE, 0, 0, 0, 0, 0, RIM_SHARE, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]);
    paint.setColorFilter(fit);
    canvas.drawRect(ck.LTRBRect(-1, -1, outline[0]! + 1, outline[1]! + 1), paint);
    const pixels = readPixels(ck, canvas, { left: 0, top: 0, right: width, bottom: height });
    shares = Float32Array.from({ length: width * height * 2 }, (_, i) => pixels[(i >> 1) * 4 + (i & 1)]! / (255 * RIM_SHARE));
    fit.delete();
    paint.delete();
    surface.delete();
    if (rimShares.size >= RIM_STRIPS_KEPT) rimShares.delete(rimShares.keys().next().value!);
  } else {
    rimShares.delete(key);
  }
  rimShares.set(key, shares);
  return shares;
}

/** What `GLASS_RIM_BLENDER` makes of a strip. `edge` is a paint with the shader of the rim, whose origin is that of the shape. */
function rimImage(ck: CanvasKit, bitmap: BitmapUnder, edge: Paint, outline: number[], light: number[], strip: PixelRect): SkImage | null {
  const shares = rimSharesOf(ck, bitmap, edge, outline, strip);
  if (!shares) return null;
  const pixels = readPixels(ck, bitmap.canvas, strip);
  const [onBlack, onGrey, onWhite, white, contact, lessOnWhite, tinted] = light as [number, number, number, number, number, number, number];
  for (let i = 0, at = 0; i < pixels.length; i += 4, at += 2) {
    const [lit, dark] = [shares[at]!, shares[at + 1]!];
    if (lit === 0 && dark === 0) continue;
    const [r, g, b] = [pixels[i]! / 255, pixels[i + 1]! / 255, pixels[i + 2]! / 255];
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const whole = Math.max(tinted ? Math.max(r, g, b) : luma, 0.001);
    const shade = dark * (contact - lessOnWhite * luma);
    for (let c = 0; c < 3; c++) {
      const glass = pixels[i + c]! / 255;
      const level = luma + (glass - luma) * white;
      let strength = onBlack + (onGrey - onBlack) * Math.min(level / 0.6, 1);
      strength += (onWhite - strength) * Math.max((level - 0.6) / 0.4, 0);
      const hue = glass / whole;
      const bright = glass + lit * strength * (hue + (1 - hue) * white);
      pixels[i + c] = Math.min(Math.max(bright * (1 - shade) + (glass - luma) * shade * 0.5, 0), 1) * 255 + 0.5;
    }
  }
  return imageOf(ck, pixels, strip);
}

/**
 * Replaces what is behind a shape by what a measured material shows of it, and gives glass its shadow and rim.
 * Returns false, with nothing drawn, where CanvasKit cannot run the programs.
 */
export function paintBackdropMaterial(
  ck: CanvasKit,
  canvas: Canvas,
  material: BackdropMaterial,
  shape: BackdropShape
): boolean {
  const effects = backdropMaterialEffects(ck);
  if (!effects) return false;
  const { w, h, radius, sigma, corners } = shape;
  const { rim } = material;
  const rect = ck.LTRBRect(0, 0, w, h);
  const owned: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(object: T): T => {
    owned.push(object);
    return object;
  };
  try {
    let ground = null;
    if (material.inBounds) {
      const mask = own(ck.ImageFilter.MakeShader(own(effects.bounds.makeShader([w, h]))));
      ground = own(ck.ImageFilter.MakeBlend(ck.BlendMode.DstIn, null, mask));
    }
    const bitmap = bitmapUnder(canvas, shape);
    if (bitmap) {
      const image = own(materialImage(ck, bitmap, material, sigma));
      drawPixels(canvas, bitmap, image, bitmap.out, shape.clip);
    } else {
      const blur = own(ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Decal, ground));
      const surface = own(new ck.Paint());
      surface.setBlender(own(effects.blender.makeBlender(backdropMaterialUniforms(material))));
      canvas.save();
      shape.clip();
      canvas.saveLayer(surface, rect, blur, 0);
      canvas.restore();
      canvas.restore();
    }
    const [top, bottom] = [shape.maskedCorners & 3, (shape.maskedCorners >> 2) & 3];
    if (!rim || top % 3 || bottom % 3) return true;

    const isWhole = top + bottom === 6;
    const opacity = isWhole ? glassShadowOpacity(rim, w, h) : 0;
    const clipToEdges = () => {
      // The light is under a quarter of a level `RIM_REACH` in: 255 * 0.33 * exp(-0.468 * 14).
      const besideCorner = RIM_REACH + 1.528665 * radius;
      for (const [x, y] of [[RIM_REACH, besideCorner], [besideCorner, RIM_REACH]] as const) {
        if (w > 2 * x && h > 2 * y) canvas.clipRect(ck.LTRBRect(x, y, w - x, h - y), ck.ClipOp.Difference, false);
      }
    };
    if (opacity > 0) {
      const shadow = own(new ck.Paint());
      shadow.setAntiAlias(true);
      shadow.setColor(ck.Color4f(0, 0, 0, opacity));
      const kept = bitmap ? shadowOnBitmap(ck, bitmap, shape) : null;
      if (kept && bitmap) {
        const { device, scale } = bitmap;
        canvas.save();
        clipToEdges();
        canvas.scale(1 / scale, 1 / scale);
        canvas.drawImage(kept.image, Math.floor(device.left) - device.left - kept.reach, Math.floor(device.top) - device.top - kept.reach, shadow);
        canvas.restore();
      } else {
        drawShadow(ck, canvas, shape, shadow);
      }
    }
    const edge = own(new ck.Paint());
    const outline = [w, h, rim.shade, +!top, +!bottom, ...glassCornerOutline(shape)];
    edge.setShader(own(effects.rim.makeShader(outline)));
    const light = [...rim.light.map((value) => value / 255), rim.white, ...(isWhole ? rim.contact : [0, 0]), +!!material.tint];
    if (bitmap) {
      for (const strip of rimStrips(bitmap, shape)) {
        const image = rimImage(ck, bitmap, edge, outline, light, strip);
        if (image) drawPixels(canvas, bitmap, own(image), strip);
      }
      return true;
    }
    edge.setBlender(own(effects.rimBlender.makeBlender(light)));
    canvas.save();
    clipToEdges();
    canvas.drawRect(ck.LTRBRect(-1, -1, w + 1, h + 1), edge);
    canvas.restore();
    return true;
  } finally {
    for (const object of owned.reverse()) object.delete();
  }
}

/** What secondary text over a surface takes its color from. */
export type TextSurface = 'glass' | 'thin' | 'material';

/** The kind of surface a tint (0..1 each) makes. Of the tints in `ROWS`, those of ultra thin and thin material have less alpha than 0.7. */
export const textSurfaceOf = (tint: readonly number[], isGlass: boolean): TextSurface =>
  isGlass ? 'glass' : tint[3]! < 0.7 ? 'thin' : 'material';

/**
 * Secondary text is the ground under it times `own`, plus its luma times `luma`, plus `add` levels. Read from solid glyphs
 * over five grounds on eight surfaces in both modes in an iOS 27.2 simulator: exact on glass, within 5 of 255 on materials.
 */
const SECONDARY_TEXT: Record<'light' | 'dark', Record<TextSurface, readonly [own: number, luma: number, add: number]>> = {
  light: { glass: [1, 0, -102], thin: [1.11, -0.555, 11.4], material: [2, -1.485, 8.5] },
  dark: { glass: [1, 0, 77], thin: [1.005, -0.577, 136], material: [1.5, -1.113, 142] },
};

/** Skia blender for text drawn in its plain color, whose alpha is `alpha`: what is left of it is the coverage of the glyphs. */
const SECONDARY_TEXT_BLENDER = `
uniform float3 law;
uniform float alpha;
half4 main(half4 src, half4 dst) {
  if (src.a <= 0) return dst;
  if (dst.a <= 0) return src;
  float3 ground = float3(dst.rgb / dst.a);
  float3 text = clamp(law.x * ground + law.y * dot(ground, float3(0.2126, 0.7152, 0.0722)) + law.z, 0, 1);
  return half4(half3(mix(ground, text, min(float(src.a) / alpha, 1)) * dst.a), dst.a);
}`;

/**
 * Starts a layer that gives secondary text its color over a surface, to be ended by `canvas.restore()`. Returns false, with
 * nothing started, for any other color. The mode is that of the text: secondaryLabel is dark in light mode.
 */
export function beginSecondaryText(ck: CanvasKit, canvas: Canvas, surface: TextSurface, color: ArrayLike<number>): boolean {
  const [r, g, b, a] = [color[0]!, color[1]!, color[2]!, color[3]!];
  const isDark = Math.min(r, g, b) > 0.85;
  if (Math.abs(a - 0.6) > 0.01 || (!isDark && Math.max(r, g, b) > 0.3)) return false;
  const effect = secondaryTextEffect(ck);
  if (!effect) return false;
  const [own, luma, add] = SECONDARY_TEXT[isDark ? 'dark' : 'light'][surface];
  const paint = new ck.Paint();
  const blender = effect.makeBlender([own, luma, add / 255, a]);
  paint.setBlender(blender);
  canvas.saveLayer(paint);
  blender.delete();
  paint.delete();
  return true;
}

let secondaryTextProgram: RuntimeEffect | null | undefined;
function secondaryTextEffect(ck: CanvasKit): RuntimeEffect | null {
  if (secondaryTextProgram === undefined) {
    secondaryTextProgram = ck.rt_effect ? ck.RuntimeEffect.MakeForBlender(SECONDARY_TEXT_BLENDER) : null;
  }
  return secondaryTextProgram;
}
