/**
 * Tracking that iOS adds to SF Pro at its default letter spacing: `[size, points]`.
 *
 * Source: Apple's Human Interface Guidelines, Typography > Specifications >
 * "iOS, iPadOS, visionOS tracking values" (SF Pro).
 * https://developer.apple.com/design/human-interface-guidelines/typography
 */
const SF_PRO_TRACKING: ReadonlyArray<readonly [size: number, points: number]> = [
  [6, 0.24], [7, 0.23], [8, 0.21], [9, 0.17], [10, 0.12], [11, 0.06], [12, 0],
  [13, -0.08], [14, -0.15], [15, -0.23], [16, -0.31], [17, -0.43], [18, -0.44], [19, -0.45],
  [20, -0.45], [21, -0.36], [22, -0.26], [23, -0.1], [24, 0.07], [25, 0.15], [26, 0.22],
  [27, 0.29], [28, 0.38], [29, 0.4], [30, 0.4], [31, 0.39], [32, 0.41], [33, 0.4], [34, 0.4],
  [35, 0.38], [36, 0.37], [40, 0.37], [44, 0.37], [48, 0.35], [52, 0.33], [56, 0.3], [60, 0.26],
  [64, 0.22], [68, 0.17], [72, 0.14], [76, 0.07], [80, 0],
];

/**
 * Tracking in points of the iOS system font at `fontSize`, interpolated between the listed sizes.
 * `undefined` where iOS adds none.
 */
export function resolveAppleSystemTracking(fontSize: number): number | undefined {
  const last = SF_PRO_TRACKING.length - 1;
  if (!(fontSize < SF_PRO_TRACKING[last]![0])) return undefined;
  const next = SF_PRO_TRACKING.findIndex(([size]) => size >= fontSize);
  const [size, points] = SF_PRO_TRACKING[next]!;
  if (next === 0 || size === fontSize) return points === 0 ? undefined : points;
  const [prevSize, prevPoints] = SF_PRO_TRACKING[next - 1]!;
  return prevPoints + ((points - prevPoints) * (fontSize - prevSize)) / (size - prevSize);
}
