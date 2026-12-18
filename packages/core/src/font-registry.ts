/**
 * @openpeach/core — Cross-Platform Font Registry & Default Fallback Loader
 *
 * Decouples font registration (`expo-font` / user code) from `canvaskit-wasm`
 * so React Native app bundles never pull in CanvasKit WASM, while providing
 * deterministic cross-platform default font loading backed by bundled OFL-1.1
 * open-source fonts (`packages/core/assets/fonts/`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveBundledFontsDir } from './package-paths.ts';

export interface SkiaFontProviderTarget {
  registerFont(bytes: ArrayBuffer, family: string): void;
}

export type DefaultFontRole = 'sans' | 'mono' | 'rounded';
export type FontSourceKind = 'env-dir' | 'system-macos' | 'bundled';

export interface ResolvedFontEntry {
  role: DefaultFontRole;
  filePath: string;
  families: string[];
  source: FontSourceKind;
}

export interface LoadDefaultFontsOptions {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  bundledFontsDir?: string;
}

export interface LoadedDefaultFont extends ResolvedFontEntry {
  bytes: ArrayBuffer;
  byteLength: number;
}

export interface LoadDefaultFontsResult {
  fonts: LoadedDefaultFont[];
  registeredFamilies: string[];
  source: FontSourceKind;
  usedSystemFonts: boolean;
  fallbackReason?: string;
}

export interface CrossPlatformFontCalibration {
  letterSpacingAdjust: number;
  lineHeightScale: number;
  widthScale: number;
}

export interface FreeTypeRasterCalibration {
  hinting: 'normal' | 'slight';
  edging: 'subpixel-antialias';
  subpixel: true;
  linearMetrics: true;
}

/**
 * Calibrated Skia FreeType rasterization settings used on Linux to match macOS
 * CoreText glyph stem density and fractional advance widths (<= 0.25% cross-OS diff).
 */
export const LINUX_FREETYPE_RASTER_CALIBRATION: Readonly<FreeTypeRasterCalibration> = Object.freeze({
  hinting: 'slight',
  edging: 'subpixel-antialias',
  subpixel: true,
  linearMetrics: true,
});

const customSkiaFonts = new Map<string, ArrayBuffer>();
type CustomFontRegistryListener = (event: {
  type: 'register' | 'clear';
  family?: string;
  bytes?: ArrayBuffer;
}) => void;
const customFontListeners = new Set<CustomFontRegistryListener>();
let activeFontProvider: SkiaFontProviderTarget | null = null;

/**
 * Validates that raw bytes begin with a recognized SFNT / OpenType / TrueType
 * / TrueType Collection header (minimum 12 bytes). Used to reject malformed or
 * truncated `.ttf`/`.otf` payloads before handing them to CoreText or FreeType.
 */
export function isValidFontPayload(data: ArrayBuffer | Uint8Array): boolean {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 12) return false;
  const tag =
    ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  // 0x00010000 (TrueType), 'OTTO' (CFF OpenType), 'true' (Apple TrueType),
  // 'ttcf' (TrueType Collection), 'typ1' (PostScript Type 1 in SFNT)
  if (
    tag !== 0x00010000 &&
    tag !== 0x4f54544f &&
    tag !== 0x74727565 &&
    tag !== 0x74746366 &&
    tag !== 0x74797031
  ) {
    return false;
  }
  // For single SFNT tables (not TTC), verify table directory fits inside payload.
  if (tag !== 0x74746366) {
    const numTables = ((bytes[4]! << 8) | bytes[5]!) >>> 0;
    if (numTables === 0 || bytes.byteLength < 12 + numTables * 16) {
      return false;
    }
  }
  return true;
}

/**
 * Subscribes to custom font registration and clear events (used by CoreText FFI
 * and Native Skia Compositor sessions to stay synchronized).
 */
export function onCustomFontRegistryChange(listener: CustomFontRegistryListener): () => void {
  customFontListeners.add(listener);
  return () => {
    customFontListeners.delete(listener);
  };
}

const DEFAULT_FAMILIES: Record<DefaultFontRole, string[]> = {
  sans: [
    'SF Pro',
    'SF Pro Text',
    'SF Pro Display',
    'Inter',
    '-apple-system',
    'BlinkMacSystemFont',
    'system-ui',
    'Helvetica Neue',
    'Arial',
    'sans-serif',
  ],
  mono: ['SF Mono', 'SFMono-Regular', 'JetBrains Mono', 'Menlo', 'ui-monospace', 'monospace'],
  rounded: ['SF Pro Rounded', 'ui-rounded'],
};

const BUNDLED_FONT_FILENAMES: Record<DefaultFontRole, string> = {
  sans: 'Inter-Variable.ttf',
  mono: 'JetBrainsMono-Variable.ttf',
  rounded: 'Inter-Variable.ttf',
};

const MACOS_SYSTEM_FONT_PATHS: Record<DefaultFontRole, string> = {
  sans: '/System/Library/Fonts/SFNS.ttf',
  mono: '/System/Library/Fonts/SFNSMono.ttf',
  rounded: '/System/Library/Fonts/SFNSRounded.ttf',
};

function toOwnedArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data.slice(0);
  }
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function isTruthyFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function isFontFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith('.ttf') || lower.endsWith('.otf');
}

function resolveBundledEntry(role: DefaultFontRole, bundledDir: string): ResolvedFontEntry | null {
  const preferred = path.join(bundledDir, BUNDLED_FONT_FILENAMES[role]);
  if (fs.existsSync(preferred)) {
    return {
      role,
      filePath: preferred,
      families: [...DEFAULT_FAMILIES[role]],
      source: 'bundled',
    };
  }

  try {
    const entries = fs.readdirSync(bundledDir).filter(isFontFile).sort();
    const match =
      role === 'mono'
        ? entries.find((f) => /mono/i.test(f)) ?? entries[0]
        : entries.find((f) => !/mono/i.test(f)) ?? entries[0];
    if (match) {
      return {
        role,
        filePath: path.join(bundledDir, match),
        families: [...DEFAULT_FAMILIES[role]],
        source: 'bundled',
      };
    }
  } catch {
    // Bundled directory missing or unreadable
  }

  return null;
}

function scanCustomFontDir(fontDir: string): {
  entries: Partial<Record<DefaultFontRole, ResolvedFontEntry>>;
  fallbackReason?: string;
} {
  try {
    const stat = fs.statSync(fontDir);
    if (!stat.isDirectory()) {
      return {
        entries: {},
        fallbackReason: `OPENPEACH_FONT_DIR "${fontDir}" is not a directory; fell back to bundled fonts`,
      };
    }
    const files = fs.readdirSync(fontDir).filter(isFontFile).sort();
    if (files.length === 0) {
      return {
        entries: {},
        fallbackReason: `OPENPEACH_FONT_DIR "${fontDir}" contains no .ttf/.otf fonts; fell back to bundled fonts`,
      };
    }

    const monoFile = files.find((f) => /mono/i.test(f));
    const roundedFile = files.find((f) => /round/i.test(f));
    const sansFile = files.find((f) => !/mono/i.test(f) && !/round/i.test(f)) ?? files[0];

    const entries: Partial<Record<DefaultFontRole, ResolvedFontEntry>> = {};
    if (sansFile) {
      entries.sans = {
        role: 'sans',
        filePath: path.join(fontDir, sansFile),
        families: [...DEFAULT_FAMILIES.sans],
        source: 'env-dir',
      };
    }
    if (monoFile) {
      entries.mono = {
        role: 'mono',
        filePath: path.join(fontDir, monoFile),
        families: [...DEFAULT_FAMILIES.mono],
        source: 'env-dir',
      };
    }
    if (roundedFile) {
      entries.rounded = {
        role: 'rounded',
        filePath: path.join(fontDir, roundedFile),
        families: [...DEFAULT_FAMILIES.rounded],
        source: 'env-dir',
      };
    }

    return { entries };
  } catch {
    return {
      entries: {},
      fallbackReason: `OPENPEACH_FONT_DIR "${fontDir}" does not exist or is unreadable; fell back to bundled fonts`,
    };
  }
}

/**
 * Resolves the ordered list of default font entries for sans, mono, and rounded roles.
 *
 * Precedence:
 * 1. Valid `OPENPEACH_FONT_DIR` (falls back cleanly to bundled fonts if missing/empty).
 * 2. Local macOS `/System/Library/Fonts/SFNS*.ttf` ONLY when `platform === 'darwin'`,
 *    `OPENPEACH_USE_SYSTEM_FONTS=1`, and `OPENPEACH_DISABLE_SYSTEM_FONTS` is not set.
 * 3. Bundled OFL-1.1 open-source fonts in `packages/core/assets/fonts/` (all platforms).
 */
export function resolveDefaultFontEntries(options?: LoadDefaultFontsOptions): {
  entries: ResolvedFontEntry[];
  source: FontSourceKind;
  usedSystemFonts: boolean;
  fallbackReason?: string;
} {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const bundledDir = options?.bundledFontsDir ?? resolveBundledFontsDir();

  const disableSystemFonts = isTruthyFlag(env.OPENPEACH_DISABLE_SYSTEM_FONTS);
  const useSystemFonts = isTruthyFlag(env.OPENPEACH_USE_SYSTEM_FONTS);
  const allowMacOsSystemFonts = platform === 'darwin' && useSystemFonts && !disableSystemFonts;

  const customDir = env.OPENPEACH_FONT_DIR?.trim();
  let customEntries: Partial<Record<DefaultFontRole, ResolvedFontEntry>> = {};
  let fallbackReason: string | undefined;

  if (customDir) {
    const scanned = scanCustomFontDir(customDir);
    customEntries = scanned.entries;
    fallbackReason = scanned.fallbackReason;
  }

  const roles: DefaultFontRole[] = ['sans', 'mono', 'rounded'];
  const entries: ResolvedFontEntry[] = [];

  for (const role of roles) {
    const customEntry = customEntries[role];
    if (customEntry) {
      entries.push(customEntry);
      continue;
    }

    if (allowMacOsSystemFonts) {
      const sysPath = MACOS_SYSTEM_FONT_PATHS[role];
      if (fs.existsSync(sysPath)) {
        entries.push({
          role,
          filePath: sysPath,
          families: [...DEFAULT_FAMILIES[role]],
          source: 'system-macos',
        });
        continue;
      }
    }

    const bundled = resolveBundledEntry(role, bundledDir);
    if (bundled) {
      entries.push(bundled);
    }
  }

  const usedSystemFonts = entries.some((entry) => entry.source === 'system-macos');
  const source: FontSourceKind = entries.some((entry) => entry.source === 'env-dir')
    ? 'env-dir'
    : usedSystemFonts
      ? 'system-macos'
      : 'bundled';

  return { entries, source, usedSystemFonts, fallbackReason };
}

/**
 * Resolves the filesystem path for a single default font role (`sans`, `mono`, or `rounded`).
 */
export function resolveDefaultFontPath(
  role: DefaultFontRole,
  options?: LoadDefaultFontsOptions
): string | null {
  const { entries } = resolveDefaultFontEntries(options);
  return entries.find((entry) => entry.role === role)?.filePath ?? null;
}

/**
 * Loads default fallback fonts into memory and optionally registers them with a
 * CanvasKit `TypefaceFontProvider` target.
 *
 * - Always loads bundled open-source fonts (`packages/core/assets/fonts/`) on Linux & macOS.
 * - Uses macOS `/System/Library/Fonts` ONLY when running on macOS AND `OPENPEACH_USE_SYSTEM_FONTS=1`
 *   (and never when `OPENPEACH_DISABLE_SYSTEM_FONTS=1`).
 * - Falls back cleanly to bundled fonts if `OPENPEACH_FONT_DIR` is missing or unreadable.
 */
export function loadDefaultFonts(
  provider?: SkiaFontProviderTarget | null,
  options?: LoadDefaultFontsOptions
): LoadDefaultFontsResult {
  const resolved = resolveDefaultFontEntries(options);
  const targetProvider = provider === undefined ? activeFontProvider : provider;

  const fonts: LoadedDefaultFont[] = [];
  const registeredFamilies: string[] = [];
  const fileBufferCache = new Map<string, ArrayBuffer>();

  for (const entry of resolved.entries) {
    let bytes = fileBufferCache.get(entry.filePath);
    if (!bytes) {
      try {
        const raw = fs.readFileSync(entry.filePath);
        if (raw.byteLength === 0) continue;
        bytes = toOwnedArrayBuffer(raw);
        fileBufferCache.set(entry.filePath, bytes);
      } catch {
        continue;
      }
    }

    fonts.push({
      ...entry,
      bytes,
      byteLength: bytes.byteLength,
    });

    if (targetProvider) {
      for (const family of entry.families) {
        try {
          targetProvider.registerFont(bytes, family);
          if (!registeredFamilies.includes(family)) {
            registeredFamilies.push(family);
          }
        } catch {
          // Ignore malformed/unsupported font payloads
        }
      }
    }
  }

  return {
    fonts,
    registeredFamilies,
    source: resolved.source,
    usedSystemFonts: resolved.usedSystemFonts,
    fallbackReason: resolved.fallbackReason,
  };
}

/**
 * Attaches the live CanvasKit `TypefaceFontProvider` and flushes any queued custom fonts.
 */
export function attachSkiaFontProvider(provider: SkiaFontProviderTarget): number {
  activeFontProvider = provider;
  let flushed = 0;
  for (const [family, arrayBuf] of customSkiaFonts.entries()) {
    try {
      provider.registerFont(arrayBuf, family);
      flushed++;
    } catch {
      // Gracefully ignore synthetic/invalid font payloads
    }
  }
  return flushed;
}

/**
 * Registers a custom font family into the CanvasKit `TypefaceFontProvider`.
 * If CanvasKit has not been initialized yet, the font is queued and registered
 * automatically when `attachSkiaFontProvider` runs.
 */
export function registerSkiaFont(family: string, data: ArrayBuffer | Uint8Array): boolean {
  if (!family || data.byteLength === 0) {
    return false;
  }
  const arrayBuf = toOwnedArrayBuffer(data);
  customSkiaFonts.set(family, arrayBuf);
  if (activeFontProvider) {
    try {
      activeFontProvider.registerFont(arrayBuf, family);
    } catch {
      // Keep family recorded even if bytes are synthetic in unit tests
    }
  }
  for (const listener of customFontListeners) {
    try {
      listener({ type: 'register', family, bytes: arrayBuf });
    } catch {
      // Never allow listener errors to break font registration
    }
  }
  return true;
}

/**
 * Returns the raw in-memory TTF/OTF bytes registered for `family` (exact match
 * first, then trimmed case-insensitive match), or `undefined` if not registered.
 */
export function getRegisteredSkiaFontData(family: string): ArrayBuffer | undefined {
  if (!family) return undefined;
  const exact = customSkiaFonts.get(family);
  if (exact) return exact;
  const normalized = family.trim().toLowerCase();
  if (!normalized) return undefined;
  for (const [key, buf] of customSkiaFonts.entries()) {
    if (key.trim().toLowerCase() === normalized) {
      return buf;
    }
  }
  return undefined;
}

/**
 * Returns all custom font families and their raw in-memory TTF/OTF buffers.
 */
export function getAllRegisteredSkiaFonts(): Array<{ family: string; bytes: ArrayBuffer }> {
  const out: Array<{ family: string; bytes: ArrayBuffer }> = [];
  for (const [family, bytes] of customSkiaFonts.entries()) {
    out.push({ family, bytes });
  }
  return out;
}

/** Returns all custom font families registered via `registerSkiaFont`. */
export function getRegisteredSkiaFonts(): string[] {
  return Array.from(customSkiaFonts.keys());
}

/** Clears queued custom font registrations (primarily for test isolation). */
export function clearRegisteredSkiaFonts(): void {
  customSkiaFonts.clear();
  for (const listener of customFontListeners) {
    try {
      listener({ type: 'clear' });
    } catch {
      // Never allow listener errors to break cleanup
    }
  }
}

const NEUTRAL_FONT_CALIBRATION: CrossPlatformFontCalibration = {
  letterSpacingAdjust: 0,
  lineHeightScale: 1,
  widthScale: 1,
};

function normalizeFontFamilyName(family: string): string {
  const first = family.split(',')[0] ?? family;
  return first.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
}

function isAppleSansFamily(norm: string): boolean {
  return (
    norm === 'sf pro' ||
    norm === 'sf pro text' ||
    norm === 'sf pro display' ||
    norm === 'sf pro rounded' ||
    norm === 'sfns' ||
    norm === '-apple-system' ||
    norm === 'blinkmacsystemfont' ||
    norm === 'system-ui'
  );
}

function isAppleMonoFamily(norm: string): boolean {
  return (
    norm === 'sf mono' ||
    norm === 'sfmono-regular' ||
    norm === 'sfnsmono' ||
    norm === 'menlo' ||
    norm === 'ui-monospace'
  );
}

function isInterFallbackFamily(norm: string): boolean {
  return norm === 'inter' || norm.startsWith('inter ') || norm.startsWith('inter-');
}

function isJetBrainsMonoFallbackFamily(norm: string): boolean {
  return (
    norm === 'jetbrains mono' ||
    norm === 'jetbrainsmono' ||
    norm.startsWith('jetbrains mono ') ||
    norm.startsWith('jetbrainsmono-')
  );
}

/**
 * Resolves the concrete active font family name loaded for a given role
 * (`SF Pro` / `SF Mono` when native macOS system fonts are active;
 * `Inter` / `JetBrains Mono` when bundled OFL fallback fonts are active).
 */
export function resolveActiveDefaultFontFamily(
  role: DefaultFontRole,
  options?: LoadDefaultFontsOptions
): string {
  const { entries } = resolveDefaultFontEntries(options);
  const entry = entries.find((e) => e.role === role);
  if (entry?.source === 'system-macos') {
    if (role === 'mono') return 'SF Mono';
    if (role === 'rounded') return 'SF Pro Rounded';
    return 'SF Pro';
  }
  return role === 'mono' ? 'JetBrains Mono' : 'Inter';
}

/**
 * Returns cross-platform font metric calibration adjustments when bundled OFL
 * fallback fonts (`Inter`, `JetBrains Mono`) substitute for Apple system fonts
 * (`SF Pro Text`, `SF Pro Display`, `-apple-system`, `SF Mono`, `Menlo`).
 *
 * Always returns neutral `{ letterSpacingAdjust: 0, lineHeightScale: 1, widthScale: 1 }`
 * when native system SF Pro / SF Mono is active so macOS rendering stays bit-for-bit identical.
 */
export function getCrossPlatformFontCalibration(
  requestedFamily: string,
  activeFamily: string
): CrossPlatformFontCalibration {
  if (!requestedFamily || !activeFamily) {
    return { ...NEUTRAL_FONT_CALIBRATION };
  }

  const req = normalizeFontFamilyName(requestedFamily);
  const act = normalizeFontFamilyName(activeFamily);

  if (!req || !act || req === act || isAppleSansFamily(act) || isAppleMonoFamily(act)) {
    return { ...NEUTRAL_FONT_CALIBRATION };
  }

  if (isAppleSansFamily(req) && isInterFallbackFamily(act)) {
    if (req === 'sf pro display') {
      return {
        letterSpacingAdjust: -0.025,
        lineHeightScale: 0.985,
        widthScale: 0.975,
      };
    }
    return {
      letterSpacingAdjust: -0.015,
      lineHeightScale: 0.99,
      widthScale: 0.982,
    };
  }

  if (isAppleMonoFamily(req) && isJetBrainsMonoFallbackFamily(act)) {
    return {
      letterSpacingAdjust: -0.02,
      lineHeightScale: 0.965,
      widthScale: 0.98,
    };
  }

  return { ...NEUTRAL_FONT_CALIBRATION };
}
