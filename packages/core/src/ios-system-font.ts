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
