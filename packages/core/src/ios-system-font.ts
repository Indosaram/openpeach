/**
 * @openpeach/core — iOS system font vertical metrics (environment-agnostic, no Node imports).
 */

/**
 * Vertical metrics (`hhea`, font units) of the iOS system font, read from the iOS 27.2 simulator
 * runtime's `System/Library/Fonts/Core/SFUI.ttf` (`SFUIRounded.ttf` and `SFUIMono.ttf` carry the
 * same values). They define `UIFont.ascender` / `descender` / `lineHeight` on iOS. The host's
 * macOS `SFNS.ttf` uses different metrics (1980 / -432), so the rasterizer cannot read them from
 * `NSFont`.
 */
export const IOS_SYSTEM_FONT_VERTICAL_METRICS = Object.freeze({
  unitsPerEm: 2048,
  ascender: 1950,
  descender: 494,
});

/**
 * Height of `lineCount` lines of system-font text with no explicit lineHeight, as React Native iOS
 * measures it: TextKit stacks `UIFont.lineHeight` ((ascender + descender) / unitsPerEm per point)
 * and RCTTextShadowView ceils the result to the screen's pixel grid (RCTCeilPixelValue).
 */
export function iosSystemTextBoxHeight(lineCount: number, fontSize: number, pixelScale: number): number {
  const { ascender, descender, unitsPerEm } = IOS_SYSTEM_FONT_VERTICAL_METRICS;
  return Math.ceil((lineCount * fontSize * (ascender + descender) * pixelScale) / unitsPerEm) / pixelScale;
}

/**
 * Computes iOS `UIFont` / `RCTApplyBaselineOffset` vertical line step and first-line baseline
 * offset from a custom font's CoreText/TrueType ascent, descent, and leading (all positive in pt).
 *
 * Unlike system SF Pro (where macOS `SFNS.ttf` differs from iOS `SFUI.ttf`), custom TTF/OTF
 * fonts carry identical `hhea`/`OS/2` metrics on macOS and iOS Simulator, so their own
 * CoreText metrics are authoritative.
 */
export function computeCustomFontLineMetrics(
  ascentPt: number,
  descentPt: number,
  leadingPt: number,
  explicitLineHeightPt?: number
): { naturalLineHeight: number; lineStep: number; firstBaseline: number } {
  const asc = Math.max(0, Number.isFinite(ascentPt) ? ascentPt : 0);
  const desc = Math.max(0, Number.isFinite(descentPt) ? descentPt : 0);
  const lead = Math.max(0, Number.isFinite(leadingPt) ? leadingPt : 0);
  const naturalLineHeight = asc + desc + lead;
  if (
    typeof explicitLineHeightPt === 'number' &&
    Number.isFinite(explicitLineHeightPt) &&
    explicitLineHeightPt > 0
  ) {
    const firstBaseline =
      explicitLineHeightPt >= naturalLineHeight
        ? (explicitLineHeightPt + asc - desc) / 2
        : explicitLineHeightPt - desc;
    return {
      naturalLineHeight,
      lineStep: explicitLineHeightPt,
      firstBaseline,
    };
  }
  return {
    naturalLineHeight,
    lineStep: naturalLineHeight,
    firstBaseline: asc,
  };
}

