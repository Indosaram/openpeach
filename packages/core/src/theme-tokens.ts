/**
 * OpenPeach Core — iOS Semantic Light/Dark Mode Color Tokens & Dynamic Type Scaling
 *
 * Pure TypeScript (zero Node/Bun-specific imports) so it runs identically in
 * Bun host rendering, React Native runtime, SwiftUI lowering, and browser CanvasKit/Skia.
 */

export type ColorScheme = 'light' | 'dark';

export interface ThemeEnvironment {
  colorScheme: ColorScheme;
  dynamicTypeScale: number;
}

export const DYNAMIC_TYPE_MIN_SCALE = 0.85;
export const DYNAMIC_TYPE_MAX_SCALE = 1.5;
export const DEFAULT_DYNAMIC_TYPE_SCALE = 1.0;

export const DEFAULT_THEME_ENVIRONMENT: Readonly<ThemeEnvironment> = Object.freeze({
  colorScheme: 'light',
  dynamicTypeScale: DEFAULT_DYNAMIC_TYPE_SCALE,
});

export interface SemanticColorTokens {
  systemBackground: string;
  secondarySystemBackground: string;
  tertiarySystemBackground: string;
  systemGroupedBackground: string;
  secondarySystemGroupedBackground: string;
  tertiarySystemGroupedBackground: string;
  label: string;
  secondaryLabel: string;
  tertiaryLabel: string;
  placeholderText: string;
  separator: string;
  opaqueSeparator: string;
  systemFill: string;
  secondarySystemFill: string;
  systemBlue: string;
  systemGreen: string;
  systemRed: string;
  systemOrange: string;
  systemYellow: string;
  systemGray: string;
  systemGray2: string;
  systemGray3: string;
  systemGray4: string;
  systemGray5: string;
  systemGray6: string;
  tabBarBackground: string;
  alertBackground: string;
  chromeControlBackground: string;
  chromeControlBorder: string;
  homeIndicator: string;
}

export type SemanticColorTokenName = keyof SemanticColorTokens;

export const LIGHT_THEME_TOKENS: Readonly<SemanticColorTokens> = Object.freeze({
  systemBackground: '#FFFFFF',
  secondarySystemBackground: '#F2F2F7',
  tertiarySystemBackground: '#FFFFFF',
  systemGroupedBackground: '#F2F2F7',
  secondarySystemGroupedBackground: '#FFFFFF',
  tertiarySystemGroupedBackground: '#F2F2F7',
  label: '#000000',
  secondaryLabel: '#3C3C43',
  tertiaryLabel: '#8E8E93',
  placeholderText: '#8E8E93',
  separator: '#C6C6C8',
  opaqueSeparator: '#C6C6C8',
  systemFill: '#E5E5EA',
  secondarySystemFill: '#E9E9EB',
  systemBlue: '#007AFF',
  systemGreen: '#34C759',
  systemRed: '#FF3B30',
  systemOrange: '#FF9500',
  systemYellow: '#FFCC00',
  systemGray: '#8E8E93',
  systemGray2: '#AEAEB2',
  systemGray3: '#C7C7CC',
  systemGray4: '#D1D1D6',
  systemGray5: '#E5E5EA',
  systemGray6: '#F2F2F7',
  tabBarBackground: 'rgba(249, 249, 251, 0.96)',
  alertBackground: '#F9F9FB',
  chromeControlBackground: '#FFFFFF',
  chromeControlBorder: 'rgba(0, 0, 0, 0.06)',
  homeIndicator: '#000000',
});

export const DARK_THEME_TOKENS: Readonly<SemanticColorTokens> = Object.freeze({
  systemBackground: '#000000',
  secondarySystemBackground: '#1C1C1E',
  tertiarySystemBackground: '#2C2C2E',
  systemGroupedBackground: '#000000',
  secondarySystemGroupedBackground: '#1C1C1E',
  tertiarySystemGroupedBackground: '#2C2C2E',
  label: '#FFFFFF',
  secondaryLabel: '#AEAEB2',
  tertiaryLabel: '#8E8E93',
  placeholderText: '#8E8E93',
  separator: '#38383A',
  opaqueSeparator: '#38383A',
  systemFill: '#3A3A3C',
  secondarySystemFill: '#39393D',
  systemBlue: '#0A84FF',
  systemGreen: '#30D158',
  systemRed: '#FF453A',
  systemOrange: '#FF9F0A',
  systemYellow: '#FFD60A',
  systemGray: '#8E8E93',
  systemGray2: '#636366',
  systemGray3: '#48484A',
  systemGray4: '#3A3A3C',
  systemGray5: '#2C2C2E',
  systemGray6: '#1C1C1E',
  tabBarBackground: 'rgba(28, 28, 30, 0.96)',
  alertBackground: '#2C2C2E',
  chromeControlBackground: '#2C2C2E',
  chromeControlBorder: 'rgba(255, 255, 255, 0.14)',
  homeIndicator: '#FFFFFF',
});

export const SEMANTIC_THEME_TOKENS: Readonly<Record<ColorScheme, Readonly<SemanticColorTokens>>> =
  Object.freeze({
    light: LIGHT_THEME_TOKENS,
    dark: DARK_THEME_TOKENS,
  });

/**
 * Clamps a Dynamic Type scale factor strictly to Apple-safe bounds `[0.85, 1.5]`.
 * Non-finite inputs (`NaN`, `Infinity`, `null`, `undefined`) fall back safely to `1.0`.
 */
export function clampDynamicTypeScale(scale: number | undefined | null): number {
  if (typeof scale !== 'number' || !Number.isFinite(scale)) {
    return DEFAULT_DYNAMIC_TYPE_SCALE;
  }
  const clamped = Math.min(DYNAMIC_TYPE_MAX_SCALE, Math.max(DYNAMIC_TYPE_MIN_SCALE, scale));
  return Math.round(clamped * 10000) / 10000;
}

/**
 * Normalizes a partial theme environment into a validated `{ colorScheme, dynamicTypeScale }`.
 */
export function normalizeThemeEnvironment(
  theme?: Partial<ThemeEnvironment> | null
): ThemeEnvironment {
  return {
    colorScheme: theme?.colorScheme === 'dark' ? 'dark' : 'light',
    dynamicTypeScale: clampDynamicTypeScale(theme?.dynamicTypeScale),
  };
}

/**
 * Returns the semantic color token palette for the requested color scheme.
 */
export function getThemeTokens(colorScheme: ColorScheme = 'light'): Readonly<SemanticColorTokens> {
  return colorScheme === 'dark' ? DARK_THEME_TOKENS : LIGHT_THEME_TOKENS;
}

/**
 * Returns the appropriate iOS status bar foreground style for a given color scheme.
 * Light backgrounds use dark status bar content; dark backgrounds use light content.
 */
export function getStatusBarStyleForColorScheme(
  colorScheme: ColorScheme = 'light'
): 'dark' | 'light' {
  return colorScheme === 'dark' ? 'light' : 'dark';
}

function stripSemanticPrefix(value: string): string {
  if (value.startsWith('semantic:')) {
    return value.slice('semantic:'.length);
  }
  if (value.startsWith('@token:')) {
    return value.slice('@token:'.length);
  }
  return value;
}

/**
 * Returns true if the given string matches a known iOS semantic color token name.
 */
export function isSemanticColorToken(value: string | undefined | null): value is SemanticColorTokenName {
  if (typeof value !== 'string' || value.length === 0) return false;
  const key = stripSemanticPrefix(value.trim());
  return Object.prototype.hasOwnProperty.call(LIGHT_THEME_TOKENS, key);
}

/**
 * Resolves a semantic color token (e.g. `'systemBackground'`, `'label'`, `'semantic:systemBlue'`)
 * into its concrete hex/rgba value for `colorScheme`. Non-token color strings are returned as-is.
 */
export function resolveSemanticColor(
  color: string | undefined | null,
  colorScheme: ColorScheme = 'light'
): string | undefined {
  if (typeof color !== 'string' || color.length === 0) return undefined;
  const trimmed = color.trim();
  const key = stripSemanticPrefix(trimmed);
  const tokens = getThemeTokens(colorScheme);
  if (Object.prototype.hasOwnProperty.call(tokens, key)) {
    return tokens[key as SemanticColorTokenName];
  }
  return color;
}

/**
 * Scales a base typography point size by the clamped Dynamic Type scale factor.
 */
export function scaleFontSize(baseFontSize: number, dynamicTypeScale?: number | null): number {
  const safeBase = Number.isFinite(baseFontSize) && baseFontSize > 0 ? baseFontSize : 16;
  const scale = clampDynamicTypeScale(dynamicTypeScale);
  return Math.round(safeBase * scale * 100) / 100;
}
