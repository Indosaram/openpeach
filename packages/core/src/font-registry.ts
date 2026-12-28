/**
 * @openpeach/core — Cross-Platform Font Registry & Default Fallback Loader
 *
 * Decouples font registration (`expo-font` / user code) from `canvaskit-wasm`
 * so React Native app bundles never pull in CanvasKit WASM, while providing
 * deterministic cross-platform default font loading backed by bundled OFL-1.1
 * open-source fonts (`packages/core/assets/fonts/`).
 */

import crypto from 'node:crypto';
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
  customFontLineHeightRatioCache.delete(family.trim().toLowerCase());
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

const customFontLineHeightRatioCache = new Map<string, number | null>();

/**
 * Reads `(ascent - descent + lineGap) / unitsPerEm` from the SFNT `head` and `hhea`
 * tables of a registered TTF/OTF font. Returns `null` if unavailable or invalid.
 */
export function getRegisteredSkiaFontLineHeightRatio(family: string): number | null {
  if (!family) return null;
  const key = family.trim().toLowerCase();
  const cached = customFontLineHeightRatioCache.get(key);
  if (cached !== undefined) return cached;
  const buf = getRegisteredSkiaFontData(family);
  if (!buf || buf.byteLength < 12) {
    customFontLineHeightRatioCache.set(key, null);
    return null;
  }
  const view = new DataView(buf);
  const numTables = view.getUint16(4, false);
  if (12 + numTables * 16 > buf.byteLength) {
    customFontLineHeightRatioCache.set(key, null);
    return null;
  }
  let headOff = -1;
  let headLen = 0;
  let hheaOff = -1;
  let hheaLen = 0;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(
      view.getUint8(rec),
      view.getUint8(rec + 1),
      view.getUint8(rec + 2),
      view.getUint8(rec + 3),
    );
    const off = view.getUint32(rec + 8, false);
    const len = view.getUint32(rec + 12, false);
    if (tag === 'head') {
      headOff = off;
      headLen = len;
    } else if (tag === 'hhea') {
      hheaOff = off;
      hheaLen = len;
    }
  }
  if (
    headOff < 0 ||
    hheaOff < 0 ||
    headLen < 20 ||
    hheaLen < 10 ||
    headOff + 20 > buf.byteLength ||
    hheaOff + 10 > buf.byteLength
  ) {
    customFontLineHeightRatioCache.set(key, null);
    return null;
  }
  const unitsPerEm = view.getUint16(headOff + 18, false);
  if (unitsPerEm <= 0) {
    customFontLineHeightRatioCache.set(key, null);
    return null;
  }
  const ascender = view.getInt16(hheaOff + 4, false);
  const descender = view.getInt16(hheaOff + 6, false);
  const lineGap = view.getInt16(hheaOff + 8, false);
  const ratio = (ascender - descender + lineGap) / unitsPerEm;
  const result = Number.isFinite(ratio) && ratio > 0 ? ratio : null;
  customFontLineHeightRatioCache.set(key, result);
  return result;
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
  customFontLineHeightRatioCache.clear();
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

// ---------------------------------------------------------------------------
// On-Demand OFL CJK Font Fallback (Noto Sans KR / Noto Sans JP)
// ---------------------------------------------------------------------------

export type CjkScriptId = 'kr' | 'jp';

export interface CjkFontSpec {
  id: CjkScriptId;
  filename: string;
  url: string;
  sha256: string;
  families: readonly string[];
}

/**
 * Pinned OFL-1.1 Noto Sans KR / Noto Sans JP variable fonts fetched lazily on demand
 * when CJK codepoints (U+3000–U+9FFF, U+AC00–U+D7AF) are detected under CanvasKit/Linux
 * or `OPENPEACH_DISABLE_SYSTEM_FONTS=1`. Never bundled into `packages/core/assets/fonts/`.
 */
export const CJK_FONT_SPECS: Readonly<Record<CjkScriptId, CjkFontSpec>> = Object.freeze({
  kr: Object.freeze({
    id: 'kr' as const,
    filename: 'NotoSansKR-Variable.ttf',
    url: 'https://raw.githubusercontent.com/google/fonts/4efc2774c63917927efe769ca845def6bd6debae/ofl/notosanskr/NotoSansKR%5Bwght%5D.ttf',
    sha256: '194018e6b2b293a7964f037b25c0249ce1418bc9ab3c971060a03aa57861e252',
    families: Object.freeze(['Noto Sans KR', 'Apple SD Gothic Neo']),
  }),
  jp: Object.freeze({
    id: 'jp' as const,
    filename: 'NotoSansJP-Variable.ttf',
    url: 'https://raw.githubusercontent.com/google/fonts/295d98a7a0c17c68f1341eaeea354e7960ea70d3/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf',
    sha256: 'c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f',
    families: Object.freeze(['Noto Sans JP', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN']),
  }),
});

export interface CjkScriptDetection {
  hasCjk: boolean;
  needsKorean: boolean;
  needsJapanese: boolean;
  scripts: CjkScriptId[];
}

/**
 * Detects CJK codepoints in `U+3000–U+9FFF` (CJK symbols, Hiragana, Katakana,
 * CJK Unified Ideographs) and `U+AC00–U+D7AF` (Hangul Syllables).
 */
export function detectCjkScripts(text: string): CjkScriptDetection {
  let needsKorean = false;
  let needsJapanese = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7af) {
      needsKorean = true;
    } else if (code >= 0x3130 && code <= 0x318f) {
      needsKorean = true;
    } else if (code >= 0x3000 && code <= 0x9fff) {
      needsJapanese = true;
    }
    if (needsKorean && needsJapanese) break;
  }
  const scripts: CjkScriptId[] = [];
  if (needsKorean) scripts.push('kr');
  if (needsJapanese) scripts.push('jp');
  return {
    hasCjk: scripts.length > 0,
    needsKorean,
    needsJapanese,
    scripts,
  };
}

export function computeFontSha256(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function verifyFontSha256(data: ArrayBuffer | Uint8Array, expectedSha256: string): boolean {
  return computeFontSha256(data) === expectedSha256.trim().toLowerCase();
}

export interface EnsureCjkFontsOptions {
  env?: Record<string, string | undefined>;
  cacheDir?: string;
  cwd?: string;
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  verifyEnvDirSha256?: boolean;
}

export interface EnsureCjkFontsResult {
  neededScripts: CjkScriptId[];
  loadedScripts: CjkScriptId[];
  failedScripts: CjkScriptId[];
  usedCache: boolean;
  usedEnvDir: boolean;
  errors: Partial<Record<CjkScriptId, string>>;
}

const loadedCjkFontBuffers = new Map<CjkScriptId, ArrayBuffer>();
const inflightCjkFetches = new Map<string, Promise<ArrayBuffer | null>>();
let cachedMacOsSystemCjkFaces: { kr: ArrayBuffer[]; jp: ArrayBuffer[] } | null = null;

/**
 * Extracts a single standalone SFNT font buffer from a TrueType/OpenType Collection (`.ttc`).
 * Used on macOS when `OPENPEACH_USE_SYSTEM_FONTS=1` to register all weights of system CJK
 * collections (`AppleSDGothicNeo.ttc`, `ヒラギノ角ゴシック W*.ttc`) with CanvasKit at runtime
 * without bundling any proprietary font files.
 */
function extractTtcFace(ttc: Uint8Array, faceIndex: number): ArrayBuffer | null {
  if (ttc.byteLength < 16) return null;
  const dv = new DataView(ttc.buffer, ttc.byteOffset, ttc.byteLength);
  if (dv.getUint32(0) !== 0x74746366) return null; // 'ttcf'
  const numFonts = dv.getUint32(8);
  if (faceIndex < 0 || faceIndex >= numFonts || 12 + numFonts * 4 > ttc.byteLength) return null;
  const faceOff = dv.getUint32(12 + faceIndex * 4);
  if (faceOff + 12 > ttc.byteLength) return null;
  const sfntVersion = dv.getUint32(faceOff);
  const numTables = dv.getUint16(faceOff + 4);
  if (numTables === 0 || faceOff + 12 + numTables * 16 > ttc.byteLength) return null;
  const headerSize = 12 + numTables * 16;
  let totalSize = headerSize;
  const tables: Array<{ tag: number; checkSum: number; origOff: number; len: number; newOff: number }> = [];
  for (let i = 0; i < numTables; i++) {
    const rec = faceOff + 12 + i * 16;
    const tag = dv.getUint32(rec);
    const checkSum = dv.getUint32(rec + 4);
    const origOff = dv.getUint32(rec + 8);
    const len = dv.getUint32(rec + 12);
    if (origOff + len > ttc.byteLength) return null;
    const alignedLen = (len + 3) & ~3;
    tables.push({ tag, checkSum, origOff, len, newOff: totalSize });
    totalSize += alignedLen;
  }
  const out = new Uint8Array(totalSize);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, sfntVersion);
  odv.setUint16(4, numTables);
  odv.setUint16(6, dv.getUint16(faceOff + 6));
  odv.setUint16(8, dv.getUint16(faceOff + 8));
  odv.setUint16(10, dv.getUint16(faceOff + 10));
  for (let i = 0; i < numTables; i++) {
    const t = tables[i]!;
    const rec = 12 + i * 16;
    odv.setUint32(rec, t.tag);
    odv.setUint32(rec + 4, t.checkSum);
    odv.setUint32(rec + 8, t.newOff);
    odv.setUint32(rec + 12, t.len);
    out.set(ttc.subarray(t.origOff, t.origOff + t.len), t.newOff);
  }
  return out.buffer;
}

/**
 * On macOS with `OPENPEACH_USE_SYSTEM_FONTS=1` (and not `OPENPEACH_DISABLE_SYSTEM_FONTS=1`),
 * registers the host OS's native Apple SD Gothic Neo and Hiragino Sans system fonts on
 * `provider` so Skia text measurement (`op_text_measure`) matches CoreText glyph metrics.
 */
export function loadMacOsSystemCjkFontsSync(
  provider?: SkiaFontProviderTarget | null,
  options?: { env?: Record<string, string | undefined>; platform?: NodeJS.Platform }
): CjkScriptId[] {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  if (
    platform !== 'darwin' ||
    !isTruthyFlag(env.OPENPEACH_USE_SYSTEM_FONTS) ||
    isTruthyFlag(env.OPENPEACH_DISABLE_SYSTEM_FONTS)
  ) {
    return [];
  }
  const target = provider === undefined ? activeFontProvider : provider;
  if (!target) return [];

  if (!cachedMacOsSystemCjkFaces) {
    const kr: ArrayBuffer[] = [];
    const jp: ArrayBuffer[] = [];
    try {
      const krPath = '/System/Library/Fonts/AppleSDGothicNeo.ttc';
      if (fs.existsSync(krPath)) {
        const raw = new Uint8Array(fs.readFileSync(krPath));
        // Faces 0, 2, 4, 6, 8 cover Regular (400), Medium (500), SemiBold (600), Bold (700), Light (300).
        for (const idx of [0, 2, 4, 6, 8]) {
          const face = extractTtcFace(raw, idx);
          if (face) kr.push(face);
        }
      }
    } catch {
      // System Korean font unavailable
    }
    try {
      const fontDir = '/System/Library/Fonts';
      if (fs.existsSync(fontDir)) {
        const jpFiles = fs
          .readdirSync(fontDir)
          .filter((f) => /^ヒラギノ角ゴシック W[34567]\.ttc$/.test(f.normalize('NFC')))
          .sort();
        for (const f of jpFiles) {
          const raw = new Uint8Array(fs.readFileSync(path.join(fontDir, f)));
          const face = extractTtcFace(raw, 0);
          if (face) jp.push(face);
        }
      }
    } catch {
      // System Japanese font unavailable
    }
    cachedMacOsSystemCjkFaces = { kr, jp };
  }

  const loaded: CjkScriptId[] = [];
  if (cachedMacOsSystemCjkFaces.kr.length > 0) {
    for (const face of cachedMacOsSystemCjkFaces.kr) {
      try {
        target.registerFont(face, 'Apple SD Gothic Neo');
      } catch {
        // Ignore individual face failure
      }
    }
    loaded.push('kr');
  }
  if (cachedMacOsSystemCjkFaces.jp.length > 0) {
    for (const face of cachedMacOsSystemCjkFaces.jp) {
      for (const fam of ['Hiragino Sans', 'Hiragino Kaku Gothic ProN']) {
        try {
          target.registerFont(face, fam);
        } catch {
          // Ignore individual face failure
        }
      }
    }
    loaded.push('jp');
  }
  return loaded;
}

export function resolveCjkFontCacheDir(options?: {
  cacheDir?: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
}): string {
  if (options?.cacheDir) return options.cacheDir;
  const env = options?.env ?? process.env;
  const envCacheDir = env.OPENPEACH_FONT_CACHE_DIR?.trim();
  if (envCacheDir) return envCacheDir;
  const startDir = options?.cwd ?? process.cwd();
  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(cur, '.openpeach-cache', 'fonts');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.join(path.resolve(startDir), '.openpeach-cache', 'fonts');
}

function findCjkFontInEnvDir(fontDir: string, spec: CjkFontSpec): string | null {
  try {
    if (!fs.existsSync(fontDir) || !fs.statSync(fontDir).isDirectory()) return null;
    const exact = path.join(fontDir, spec.filename);
    if (fs.existsSync(exact)) return exact;
    const files = fs.readdirSync(fontDir).filter(isFontFile).sort();
    const pattern = spec.id === 'kr' ? /noto.*kr|korean|hangul|gothic.*kr/i : /noto.*jp|japanese|hiragino/i;
    const match = files.find((f) => pattern.test(f));
    return match ? path.join(fontDir, match) : null;
  } catch {
    return null;
  }
}

function registerCjkBytesOnProvider(
  spec: CjkFontSpec,
  bytes: ArrayBuffer,
  provider?: SkiaFontProviderTarget | null
): void {
  const target = provider === undefined ? activeFontProvider : provider;
  if (!target) return;
  for (const family of spec.families) {
    try {
      target.registerFont(bytes, family);
    } catch {
      // Ignore registration failure on mock/disposed providers
    }
  }
}

/**
 * Synchronously registers any CJK fonts already present in memory, `OPENPEACH_FONT_DIR`,
 * or `.openpeach-cache/fonts/` (with SHA-256 verification on cached files).
 */
export function loadCachedCjkFontsSync(
  provider?: SkiaFontProviderTarget | null,
  options?: { env?: Record<string, string | undefined>; cacheDir?: string; cwd?: string }
): CjkScriptId[] {
  const env = options?.env ?? process.env;
  const customDir = env.OPENPEACH_FONT_DIR?.trim();
  const cacheDir = resolveCjkFontCacheDir(options);
  const loaded: CjkScriptId[] = [];

  for (const script of ['kr', 'jp'] as const) {
    const spec = CJK_FONT_SPECS[script];
    let bytes = loadedCjkFontBuffers.get(script);
    if (!bytes && customDir) {
      const envPath = findCjkFontInEnvDir(customDir, spec);
      if (envPath) {
        try {
          const raw = fs.readFileSync(envPath);
          if (isValidFontPayload(raw)) {
            bytes = toOwnedArrayBuffer(raw);
            loadedCjkFontBuffers.set(script, bytes);
          }
        } catch {
          // Fall through to cache check
        }
      }
    }
    if (!bytes) {
      const cachedPath = path.join(cacheDir, spec.filename);
      if (fs.existsSync(cachedPath)) {
        try {
          const raw = fs.readFileSync(cachedPath);
          if (isValidFontPayload(raw) && verifyFontSha256(raw, spec.sha256)) {
            bytes = toOwnedArrayBuffer(raw);
            loadedCjkFontBuffers.set(script, bytes);
          }
        } catch {
          // Ignore unreadable cache file
        }
      }
    }
    if (bytes) {
      registerCjkBytesOnProvider(spec, bytes, provider);
      loaded.push(script);
    }
  }
  return loaded;
}

/**
 * Lazily ensures OFL Noto Sans KR / Noto Sans JP fonts are loaded whenever `text`
 * contains CJK codepoints (`U+3000–U+9FFF`, `U+AC00–U+D7AF`).
 *
 * Resolution order:
 * 1. In-memory already-loaded CJK buffer
 * 2. `OPENPEACH_FONT_DIR` offline pre-warm (CI/Linux under `OPENPEACH_DISABLE_SYSTEM_FONTS=1`)
 * 3. `.openpeach-cache/fonts/` disk cache (SHA-256 verified)
 * 4. On-demand fetch from pinned GitHub OFL URL with SHA-256 verification + cache write
 *
 * Always settles cleanly — offline fetch failure returns gracefully in `failedScripts`
 * without throwing or causing an unhandled promise rejection.
 */
export async function ensureCjkFontsLoaded(
  text: string,
  provider?: SkiaFontProviderTarget | null,
  options?: EnsureCjkFontsOptions
): Promise<EnsureCjkFontsResult> {
  const detected = detectCjkScripts(text);
  if (!detected.hasCjk) {
    return {
      neededScripts: [],
      loadedScripts: [],
      failedScripts: [],
      usedCache: false,
      usedEnvDir: false,
      errors: {},
    };
  }

  const env = options?.env ?? process.env;
  const customDir = env.OPENPEACH_FONT_DIR?.trim();
  const cacheDir = resolveCjkFontCacheDir(options);
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 15_000;

  const loadedScripts: CjkScriptId[] = [];
  const failedScripts: CjkScriptId[] = [];
  const errors: Partial<Record<CjkScriptId, string>> = {};
  let usedCache = false;
  let usedEnvDir = false;

  await Promise.all(
    detected.scripts.map(async (script) => {
      const spec = CJK_FONT_SPECS[script];
      const existing = loadedCjkFontBuffers.get(script);
      if (existing) {
        registerCjkBytesOnProvider(spec, existing, provider);
        loadedScripts.push(script);
        usedCache = true;
        return;
      }

      if (customDir) {
        const envPath = findCjkFontInEnvDir(customDir, spec);
        if (envPath) {
          try {
            const raw = fs.readFileSync(envPath);
            const shaOk = !options?.verifyEnvDirSha256 || verifyFontSha256(raw, spec.sha256);
            if (isValidFontPayload(raw) && shaOk) {
              const buf = toOwnedArrayBuffer(raw);
              loadedCjkFontBuffers.set(script, buf);
              registerCjkBytesOnProvider(spec, buf, provider);
              loadedScripts.push(script);
              usedEnvDir = true;
              return;
            }
          } catch {
            // Fall through to cache / network
          }
        }
      }

      const cachedPath = path.join(cacheDir, spec.filename);
      if (fs.existsSync(cachedPath)) {
        try {
          const raw = fs.readFileSync(cachedPath);
          if (isValidFontPayload(raw) && verifyFontSha256(raw, spec.sha256)) {
            const buf = toOwnedArrayBuffer(raw);
            loadedCjkFontBuffers.set(script, buf);
            registerCjkBytesOnProvider(spec, buf, provider);
            loadedScripts.push(script);
            usedCache = true;
            return;
          }
        } catch {
          // Corrupted or unreadable cache entry — proceed to fetch
        }
      }

      const inflightKey = `${cacheDir}:${script}`;
      let inflight = inflightCjkFetches.get(inflightKey);
      if (!inflight) {
        inflight = (async (): Promise<ArrayBuffer | null> => {
          if (typeof fetchImpl !== 'function') {
            errors[script] = 'fetch unavailable';
            return null;
          }
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
          try {
            const resp = await fetchImpl(spec.url, controller ? { signal: controller.signal } : undefined);
            if (!resp || !resp.ok) {
              errors[script] = `HTTP ${resp ? resp.status : 'error'}`;
              return null;
            }
            const rawBuf = await resp.arrayBuffer();
            if (!isValidFontPayload(rawBuf)) {
              errors[script] = 'invalid SFNT payload';
              return null;
            }
            if (!verifyFontSha256(rawBuf, spec.sha256)) {
              errors[script] = 'SHA-256 verification failed';
              return null;
            }
            const owned = toOwnedArrayBuffer(rawBuf);
            try {
              fs.mkdirSync(cacheDir, { recursive: true });
              const tmpPath = `${cachedPath}.${process.pid}.${Date.now()}.tmp`;
              fs.writeFileSync(tmpPath, Buffer.from(owned));
              fs.renameSync(tmpPath, cachedPath);
            } catch {
              // Cache write failure is non-fatal; font is still usable in memory
            }
            return owned;
          } catch (err) {
            errors[script] = err instanceof Error ? err.message : String(err);
            return null;
          } finally {
            if (timer) clearTimeout(timer);
          }
        })();
        inflightCjkFetches.set(inflightKey, inflight);
      }

      try {
        const fetched = await inflight;
        if (fetched) {
          loadedCjkFontBuffers.set(script, fetched);
          registerCjkBytesOnProvider(spec, fetched, provider);
          loadedScripts.push(script);
        } else {
          failedScripts.push(script);
        }
      } catch (err) {
        errors[script] = err instanceof Error ? err.message : String(err);
        failedScripts.push(script);
      } finally {
        if (inflightCjkFetches.get(inflightKey) === inflight) {
          inflightCjkFetches.delete(inflightKey);
        }
      }
    })
  );

  return {
    neededScripts: detected.scripts,
    loadedScripts,
    failedScripts,
    usedCache,
    usedEnvDir,
    errors,
  };
}

/** Clears in-memory CJK font cache (primarily for test isolation). */
export function clearLoadedCjkFonts(): void {
  loadedCjkFontBuffers.clear();
  inflightCjkFetches.clear();
}
