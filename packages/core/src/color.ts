/**
 * CSS / React Native colour strings to straight RGBA, with no renderer dependencies so the RN
 * runtime (Animated colour interpolation) and the Skia renderer share one parser.
 */

const NAMED_COLORS: Record<string, [number, number, number, number]> = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1],
  white: [1, 1, 1, 1],
  red: [1, 0, 0, 1],
  green: [0, 0.502, 0, 1],
  blue: [0, 0, 1, 1],
  yellow: [1, 1, 0, 1],
  orange: [1, 0.647, 0, 1],
  purple: [0.502, 0, 0.502, 1],
  pink: [1, 0.753, 0.796, 1],
  cyan: [0, 1, 1, 1],
  gray: [0.502, 0.502, 0.502, 1],
  grey: [0.502, 0.502, 0.502, 1],
};

/** Parses a CSS/RN colour string to straight RGBA in 0..1. */
export function parseColorRGBA(colorStr: string | undefined | null, fallback: [number, number, number, number] = [0, 0, 0, 0]): [number, number, number, number] {
  if (!colorStr || typeof colorStr !== 'string') return fallback;
  const s = colorStr.trim().toLowerCase();
  if (NAMED_COLORS[s]) return NAMED_COLORS[s]!;

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    }
  }

  const m = s.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/
  );
  if (m) {
    const r = Math.min(255, Math.max(0, Number(m[1]))) / 255;
    const g = Math.min(255, Math.max(0, Number(m[2]))) / 255;
    const b = Math.min(255, Math.max(0, Number(m[3]))) / 255;
    const a = m[4] !== undefined ? Math.min(1, Math.max(0, Number(m[4]))) : 1;
    return [r, g, b, a];
  }

  return fallback;
}
