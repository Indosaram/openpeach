export interface SfSymbolInkBox {
  /** Top-down X offset (pt) of the ink's left edge relative to the image rect origin. */
  minX: number;
  /** Top-down Y offset (pt) of the ink's top edge relative to the image rect origin. */
  minY: number;
  /** Width (pt) of the ink bounding box. */
  width: number;
  /** Height (pt) of the ink bounding box. */
  height: number;
}

export interface SfSymbolMeasuredMetrics {
  /** AppKit NSImage.size.width (pt) at the requested pointSize on the current OS. */
  imgWidth: number;
  /** AppKit NSImage.size.height (pt) at the requested pointSize on the current OS. */
  imgHeight: number;
  /** Measured ink bounding box of the OS-rendered symbol at (imgWidth, imgHeight). */
  measuredInk: SfSymbolInkBox;
  /** OS-independent vector frame width (pt) derived from high-resolution probe. */
  targetFrameWidth: number;
  /** OS-independent vector frame height (pt) derived from high-resolution probe. */
  targetFrameHeight: number;
  /** OS-independent target ink bounding box (pt) derived from high-resolution probe. */
  targetInk: SfSymbolInkBox;
  /** OS-independent alignment frame center X (pt) in probe image coordinates. */
  targetFrameCenterX: number;
  /** OS-independent frame center Y (pt) in probe image coordinates. */
  targetFrameCenterY: number;
}

export interface SfSymbolPlacementInput {
  metrics: SfSymbolMeasuredMetrics;
  /** Destination bitmap width in points. */
  boxWidthPt: number;
  /** Destination bitmap height in points. */
  boxHeightPt: number;
  /** Backing pixel scale factor (e.g. 3 for @3x). */
  scale: number;
  /** When true, scale uniformly so the vector frame fits inside (boxWidthPt, boxHeightPt). */
  fitToBounds: boolean;
  /** Sub-pixel residual (physical px, screen X-right) between node center and bitmap center. */
  subpixelOffsetX?: number;
  /** Sub-pixel residual (physical px, screen Y-down) between node center and bitmap center. */
  subpixelOffsetY?: number;
}

export interface SfSymbolDrawRect {
  /** Top-down X coordinate (pt) to pass to drawInRect. */
  drawX: number;
  /** Top-down Y coordinate (pt) to pass to drawInRect (convert to CG bottom-up via boxH - drawY - drawH). */
  drawY: number;
  /** Width (pt) to pass to drawInRect. */
  drawW: number;
  /** Height (pt) to pass to drawInRect. */
  drawH: number;
  /** Horizontal scale applied to the OS image to match targetInk.width. */
  scaleX: number;
  /** Vertical scale applied to the OS image to match targetInk.height. */
  scaleY: number;
  /** Resulting rendered ink bounding box in bitmap top-down points (invariant across OS padding/quantization). */
  finalInkBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

/**
 * Computes an OS-independent draw rectangle for an AppKit-rendered SF Symbol by scaling
 * the symbol's runtime-measured drawn ink to the OS-independent vector ink size and
 * placing the ink directly from its measured bounds rather than OS-dependent NSImage padding.
 */
export function computeSfSymbolDrawRect(input: SfSymbolPlacementInput): SfSymbolDrawRect {
  const { metrics, boxWidthPt, boxHeightPt, scale, fitToBounds } = input;
  const subpixelOffsetX = input.subpixelOffsetX ?? 0;
  const subpixelOffsetY = input.subpixelOffsetY ?? 0;
  const safeScale = scale > 0 ? scale : 1;

  const fitScale =
    fitToBounds &&
    (metrics.targetFrameWidth > boxWidthPt || metrics.targetFrameHeight > boxHeightPt)
      ? Math.min(
          boxWidthPt / Math.max(0.001, metrics.targetFrameWidth),
          boxHeightPt / Math.max(0.001, metrics.targetFrameHeight)
        )
      : 1.0;

  const rawTargetInkW = metrics.targetInk.width * fitScale;
  const rawTargetInkH = metrics.targetInk.height * fitScale;
  const targetInkW =
    rawTargetInkW > 0 ? Math.max(1, Math.round(rawTargetInkW * safeScale)) / safeScale : 0;
  const targetInkH =
    rawTargetInkH > 0 ? Math.max(1, Math.round(rawTargetInkH * safeScale)) / safeScale : 0;

  const scaleX =
    metrics.measuredInk.width > 0 && targetInkW > 0
      ? targetInkW / metrics.measuredInk.width
      : fitScale;
  const scaleY =
    metrics.measuredInk.height > 0 && targetInkH > 0
      ? targetInkH / metrics.measuredInk.height
      : fitScale;

  const drawW = metrics.imgWidth * scaleX;
  const drawH = metrics.imgHeight * scaleY;

  const targetInkCx = metrics.targetInk.minX + metrics.targetInk.width / 2;
  const targetInkCy = metrics.targetInk.minY + metrics.targetInk.height / 2;
  const targetOffsetX = (targetInkCx - metrics.targetFrameCenterX) * fitScale;
  const targetOffsetY = (targetInkCy - metrics.targetFrameCenterY) * fitScale;

  const desiredInkCx = boxWidthPt / 2 + subpixelOffsetX / safeScale + targetOffsetX;
  const desiredInkCy = boxHeightPt / 2 + subpixelOffsetY / safeScale + targetOffsetY;
  const desiredInkX = desiredInkCx - targetInkW / 2;
  const desiredInkY = desiredInkCy - targetInkH / 2;

  const snappedInkX = Math.round(desiredInkX * safeScale) / safeScale;
  const snappedInkY = Math.round(desiredInkY * safeScale) / safeScale;

  const drawX = snappedInkX - metrics.measuredInk.minX * scaleX;
  const drawY = snappedInkY - metrics.measuredInk.minY * scaleY;

  return {
    drawX,
    drawY,
    drawW,
    drawH,
    scaleX,
    scaleY,
    finalInkBox: {
      x: drawX + metrics.measuredInk.minX * scaleX,
      y: drawY + metrics.measuredInk.minY * scaleY,
      width: metrics.measuredInk.width * scaleX,
      height: metrics.measuredInk.height * scaleY,
    },
  };
}
