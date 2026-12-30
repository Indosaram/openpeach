/**
 * Xcode `.xcassets` Catalog Parser & `GeneratedAssetSymbols.swift` Codegen
 *
 * Parses `*.colorset` and `*.imageset` asset catalog entries (including
 * `Contents.json` color spaces, light/dark luminosity appearances, and
 * `provides-namespace` folder hierarchies) and generates Xcode 15/16-compatible
 * `GeneratedAssetSymbols.swift` symbols (`ColorResource`, `ImageResource`,
 * `Color`, `Image`, `ShapeStyle`, and `UIColor` static accessors).
 */

import fs from 'node:fs';
import path from 'node:path';

export type AssetColorSpace = 'srgb' | 'display-p3' | 'extended-srgb' | 'gray-gamma-22';
export type AssetColorAppearance = 'any' | 'light' | 'dark';

export interface ScannedAssetColorComponents {
  red: number;
  green: number;
  blue: number;
  alpha: number;
  colorSpace: AssetColorSpace;
}

/** What one entry of a catalog's `Contents.json` is meant for. */
export interface CatalogVariant {
  appearance: AssetColorAppearance;
  highContrast: boolean;
  idiom: string | null;
  /** `"1x"`, `"2x"` or `"3x"`; null for a single-scale entry, absent for a colour. */
  scale?: string | null;
}

/** What the app shows when it looks a catalog entry up by name. */
export interface CatalogRequest {
  idiom: 'iphone' | 'ipad';
  scale: 2 | 3;
  style: 'light' | 'dark';
  highContrast?: boolean;
}

export interface ScannedAssetColorVariant extends CatalogVariant {
  components: ScannedAssetColorComponents;
}

export interface ScannedAssetColorset {
  /** Logical asset name used in SwiftUI `Color("<name>")` (slash-prefixed when namespaced). */
  name: string;
  /** Leaf `.colorset` directory name without extension. */
  baseName: string;
  /** Ancestor folder segments with `provides-namespace: true`. */
  namespacePath: string[];
  /** Absolute path to the `.colorset` directory. */
  colorsetDir: string;
  /** POSIX-normalized relative path of `Contents.json` (or `.colorset` dir) from `rootDir`. */
  relativePath: string;
  /** What an iPhone shows in light mode; null when the set has no value for any appearance. */
  light: ScannedAssetColorComponents | null;
  /** What an iPhone shows in dark mode, when that is another value. */
  dark: ScannedAssetColorComponents | null;
  /** The same two for an iPad, when it shows other values. */
  pad?: Pick<ScannedAssetColorset, 'light' | 'dark'>;
  /** All parsed variants from `Contents.json`. */
  variants: ScannedAssetColorVariant[];
}

export interface AssetSymbolImageInput {
  name: string;
  baseName?: string;
  namespacePath?: string[];
}

export interface AssetSymbolCodegenInput {
  assetColorsets: readonly ScannedAssetColorset[];
  assetImagesets: readonly AssetSymbolImageInput[];
}

export interface AssetSymbolCodegenOptions {
  pipeline?: 'framework';
  existingColorStaticNames?: ReadonlySet<string>;
  existingImageStaticNames?: ReadonlySet<string>;
  /** False leaves out `Color.name`, `Image(.name)` and the like; colours are still found by name. */
  declaresSymbols?: boolean;
}

const SWIFT_KEYWORDS = new Set([
  'associatedtype',
  'class',
  'deinit',
  'enum',
  'extension',
  'fileprivate',
  'func',
  'import',
  'init',
  'inout',
  'internal',
  'let',
  'open',
  'operator',
  'private',
  'precedencegroup',
  'protocol',
  'public',
  'rethrows',
  'static',
  'struct',
  'subscript',
  'typealias',
  'var',
  'break',
  'case',
  'catch',
  'continue',
  'default',
  'defer',
  'do',
  'else',
  'fallthrough',
  'for',
  'guard',
  'if',
  'in',
  'repeat',
  'return',
  'throw',
  'switch',
  'where',
  'while',
  'Any',
  'as',
  'await',
  'false',
  'is',
  'nil',
  'self',
  'Self',
  'super',
  'throws',
  'true',
  'try',
  'Type',
  'Protocol',
  'actor',
  'any',
  'async',
  'borrowing',
  'consuming',
  'isolated',
  'nonisolated',
  'sending',
  'some',
]);

/** Built-in static members on `SwiftUI.Color` / `ShapeStyle` that must not be shadowed. */
const BUILTIN_SWIFTUI_COLOR_STATICS = new Set([
  'red',
  'orange',
  'yellow',
  'green',
  'mint',
  'teal',
  'cyan',
  'blue',
  'indigo',
  'purple',
  'pink',
  'brown',
  'white',
  'gray',
  'black',
  'clear',
  'primary',
  'secondary',
  'accentColor',
]);

const SYSTEM_COLOR_FALLBACKS: Record<string, ScannedAssetColorComponents> = {
  systemBlueColor: { red: 0, green: 0.478, blue: 1, alpha: 1, colorSpace: 'srgb' },
  systemRedColor: { red: 1, green: 0.231, blue: 0.188, alpha: 1, colorSpace: 'srgb' },
  systemGreenColor: { red: 0.204, green: 0.78, blue: 0.349, alpha: 1, colorSpace: 'srgb' },
  systemOrangeColor: { red: 1, green: 0.584, blue: 0, alpha: 1, colorSpace: 'srgb' },
  systemYellowColor: { red: 1, green: 0.8, blue: 0, alpha: 1, colorSpace: 'srgb' },
  systemPinkColor: { red: 1, green: 0.176, blue: 0.333, alpha: 1, colorSpace: 'srgb' },
  systemPurpleColor: { red: 0.686, green: 0.322, blue: 0.871, alpha: 1, colorSpace: 'srgb' },
  systemIndigoColor: { red: 0.345, green: 0.337, blue: 0.839, alpha: 1, colorSpace: 'srgb' },
  systemTealColor: { red: 0.188, green: 0.69, blue: 0.78, alpha: 1, colorSpace: 'srgb' },
  systemGrayColor: { red: 0.557, green: 0.557, blue: 0.576, alpha: 1, colorSpace: 'srgb' },
  labelColor: { red: 0, green: 0, blue: 0, alpha: 1, colorSpace: 'srgb' },
  systemBackgroundColor: { red: 1, green: 1, blue: 1, alpha: 1, colorSpace: 'srgb' },
};

function tokenizeAssetName(rawName: string): string[] {
  const roughParts = rawName.split(/[^A-Za-z0-9]+/).filter((part) => part.length > 0);
  const tokens: string[] = [];
  for (const part of roughParts) {
    const split = part
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(' ')
      .filter((t) => t.length > 0);
    tokens.push(...split);
  }
  return tokens;
}

/**
 * Sanitizes an asset catalog name into a valid Xcode 15/16 lowerCamelCase Swift
 * identifier (e.g. `"brand-primary"` -> `brandPrimary`, `"Hero Image 2"` ->
 * `heroImage2`, `"123-icon"` -> `_123Icon`, `"default"` -> `` `default` ``).
 */
export function sanitizeSwiftAssetIdentifier(rawName: string): {
  identifier: string;
  escaped: string;
} {
  const tokens = tokenizeAssetName(rawName);
  if (tokens.length === 0) {
    return { identifier: '_asset', escaped: '_asset' };
  }

  let result = tokens
    .map((token, idx) => {
      const lower = token.toLowerCase();
      if (idx === 0) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');

  if (/^[0-9]/.test(result)) {
    result = `_${result}`;
  }
  if (result.length === 0) {
    result = '_asset';
  }

  const escaped = SWIFT_KEYWORDS.has(result) ? `\`${result}\`` : result;
  return { identifier: result, escaped };
}

/**
 * Sanitizes a catalog namespace folder segment into a valid PascalCase Swift
 * type identifier (e.g. `"brand-colors"` -> `BrandColors`).
 */
export function sanitizeSwiftNamespaceIdentifier(rawSegment: string): {
  identifier: string;
  escaped: string;
} {
  const tokens = tokenizeAssetName(rawSegment);
  if (tokens.length === 0) {
    return { identifier: '_Namespace', escaped: '_Namespace' };
  }

  let result = tokens
    .map((token) => {
      const lower = token.toLowerCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');

  if (/^[0-9]/.test(result)) {
    result = `_${result}`;
  }
  const escaped = SWIFT_KEYWORDS.has(result) ? `\`${result}\`` : result;
  return { identifier: result, escaped };
}

function escapeSwiftStringLiteral(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

function toPosixRelative(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).split(path.sep).join('/');
}

/**
 * Returns `true` when an `.xcassets` subfolder's `Contents.json` sets
 * `"properties": { "provides-namespace": true }`.
 */
export function readCatalogProvidesNamespace(dirPath: string): boolean {
  const contentsPath = path.join(dirPath, 'Contents.json');
  if (!fs.existsSync(contentsPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(contentsPath, 'utf8')) as {
      properties?: Record<string, unknown>;
    };
    return parsed?.properties?.['provides-namespace'] === true;
  } catch {
    return false;
  }
}

function parseRawColorChannel(
  raw: unknown,
  treatIntegersAs255: boolean,
  defaultValue: number
): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (treatIntegersAs255 && Number.isInteger(raw) && raw > 1) {
      return Math.max(0, Math.min(1, raw / 255));
    }
    return raw;
  }
  if (typeof raw !== 'string') return defaultValue;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return defaultValue;

  if (/^0x[0-9a-f]+$/i.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 16);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed / 255)) : defaultValue;
  }

  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed)) return defaultValue;

  if (treatIntegersAs255 && !trimmed.includes('.')) {
    return Math.max(0, Math.min(1, parsed / 255));
  }
  return parsed;
}

function isInteger255Channel(raw: unknown): boolean {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 1;
  }
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (/^0x[0-9a-f]+$/i.test(trimmed)) return false;
  if (trimmed.includes('.')) return false;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed > 1;
}

function normalizeColorSpace(raw: unknown): AssetColorSpace {
  if (typeof raw !== 'string') return 'srgb';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'display-p3') return 'display-p3';
  if (normalized === 'extended-srgb' || normalized === 'extended-linear-srgb') {
    return 'extended-srgb';
  }
  if (normalized === 'gray-gamma-22' || normalized === 'extended-gray') {
    return 'gray-gamma-22';
  }
  return 'srgb';
}

function parseColorEntryComponents(colorObj: Record<string, unknown>): ScannedAssetColorComponents | null {
  const colorSpace = normalizeColorSpace(colorObj['color-space']);
  const components = colorObj.components as Record<string, unknown> | undefined;

  if (components && typeof components === 'object') {
    const alpha = Math.max(0, Math.min(1, parseRawColorChannel(components.alpha, false, 1)));
    if ('white' in components) {
      const use255 = isInteger255Channel(components.white);
      const white = parseRawColorChannel(components.white, use255, 0);
      return { red: white, green: white, blue: white, alpha, colorSpace };
    }
    const use255 =
      isInteger255Channel(components.red) ||
      isInteger255Channel(components.green) ||
      isInteger255Channel(components.blue);
    const red = parseRawColorChannel(components.red, use255, 0);
    const green = parseRawColorChannel(components.green, use255, 0);
    const blue = parseRawColorChannel(components.blue, use255, 0);
    return { red, green, blue, alpha, colorSpace };
  }

  if (typeof colorObj.reference === 'string') {
    const ref = SYSTEM_COLOR_FALLBACKS[colorObj.reference];
    if (ref) return { ...ref };
  }

  return null;
}

/** The luminosity and contrast an entry of `Contents.json` declares. */
export function parseCatalogAppearances(entry: {
  appearances?: Array<{ appearance?: string; value?: string }>;
}): Pick<CatalogVariant, 'appearance' | 'highContrast'> {
  const declared = Array.isArray(entry.appearances) ? entry.appearances : [];
  const luminosity = declared.find((item) => item?.appearance === 'luminosity')?.value;
  return {
    appearance: luminosity === 'dark' || luminosity === 'light' ? luminosity : 'any',
    highContrast: declared.some((item) => item?.appearance === 'contrast' && item.value === 'high'),
  };
}

/**
 * The variant UIKit answers for `request`, or null when it finds none: the closest appearance first, then
 * the scale, then the device's own entry before the universal one. The order is measured, not documented:
 * test/fixtures/uikit-catalog-variants.json holds UIKit's answers. `needsAny` is the extra rule for
 * colours, which UIKit finds only in a set with a value for any appearance.
 */
export function pickCatalogVariant<Variant extends CatalogVariant>(
  variants: readonly Variant[],
  { idiom, scale, style, highContrast = false }: CatalogRequest,
  { needsAny = false }: { needsAny?: boolean } = {}
): Variant | null {
  const idioms: Array<string | null> = [idiom, 'universal'];
  const visible = variants.filter((variant) => idioms.includes(variant.idiom ?? 'universal'));
  if (needsAny && !visible.some((variant) => variant.appearance === 'any' && !variant.highContrast)) return null;
  const scales: Array<string | null> = scale === 3 ? ['3x', '2x', '1x'] : ['2x', '1x', '3x'];
  for (const appearance of [style, 'any']) {
    for (const contrast of highContrast ? [true, false] : [false]) {
      const matches = visible.filter((variant) => variant.appearance === appearance && variant.highContrast === contrast);
      const rank = (variant: Variant) =>
        scales.indexOf(variant.scale ?? '1x') * idioms.length + idioms.indexOf(variant.idiom ?? 'universal');
      const best = matches.sort((a, b) => rank(a) - rank(b))[0];
      if (best) return best;
    }
  }
  return null;
}

export interface CatalogImageFile {
  /** The name the app's image lookup asks the page for. */
  name: string;
  path: string;
  scale: number;
}

/**
 * The files an app's catalog images are served from. A name alone is what an iPhone shows in light mode.
 * Where the appearance, device or scale changes the file, the other files follow under the name plus those
 * traits, each after a unit separator: `Logo\u001fdark`, `Logo\u001fdark\u001fpad`, `Logo\u001f2x`.
 * `UIImage(named:)` in swift/OpenPeachSDK asks for the traits first and for the name alone last.
 */
export function catalogImageFiles(
  imagesets: ReadonlyArray<{
    name: string;
    resolvedPath: string;
    scale: string | null;
    variants: ReadonlyArray<CatalogVariant & { path: string }>;
  }>
): CatalogImageFile[] {
  const plain: CatalogRequest = { idiom: 'iphone', scale: 3, style: 'light' };
  const requests = ([3, 2] as const).flatMap((scale) =>
    (['iphone', 'ipad'] as const).flatMap((idiom) => (['light', 'dark'] as const).map((style) => ({ idiom, scale, style })))
  );
  return imagesets.flatMap(({ name, resolvedPath, scale, variants }) => {
    const file = (key: string, filePath: string, declared: string | null) => ({
      name: key,
      path: filePath,
      scale: Number.parseInt(declared ?? '1x', 10),
    });
    if (variants.length === 0) return [file(name, resolvedPath, scale)];
    // A single-scale vector is as sharp at one scale as at another.
    const candidates = variants.map(({ scale: declared, ...variant }) => ({
      ...variant,
      declared: declared ?? null,
      scale: declared ?? (/\.(?:svg|pdf)$/i.test(variant.path) ? '3x' : '1x'),
    }));
    const pick = (request: CatalogRequest) => pickCatalogVariant(candidates, request);
    const matters = (trait: 'style' | 'idiom' | 'scale') =>
      requests.some((request) => pick(request) !== pick({ ...request, [trait]: plain[trait] }));
    const [style, idiom, scales] = [matters('style'), matters('idiom'), matters('scale')];
    const base = pick(plain);
    const files = new Map(base ? [[name, file(name, base.path, base.declared)]] : []);
    for (const request of requests) {
      const variant = pick(request);
      if (!variant || variant === base) continue;
      const traits = [
        ...(style ? [request.style] : []),
        ...(idiom ? [request.idiom === 'ipad' ? 'pad' : 'phone'] : []),
        ...(scales ? [`${request.scale}x`] : []),
      ];
      const key = [name, ...traits].join('\u001f');
      files.set(key, file(key, variant.path, variant.declared));
    }
    return [...files.values()];
  });
}

/**
 * Parses a single `*.colorset` directory (`Contents.json`) into a deterministic
 * `ScannedAssetColorset` with resolved light/dark variants.
 */
export function parseColorset(
  colorsetDir: string,
  rootDir: string,
  namespacePath: readonly string[] = []
): ScannedAssetColorset | null {
  const baseName = path.basename(colorsetDir, '.colorset');
  if (!baseName) return null;

  const logicalName = namespacePath.length > 0 ? `${namespacePath.join('/')}/${baseName}` : baseName;
  const contentsPath = path.join(colorsetDir, 'Contents.json');
  const relativePath = fs.existsSync(contentsPath)
    ? toPosixRelative(rootDir, contentsPath)
    : toPosixRelative(rootDir, colorsetDir);

  const variants: ScannedAssetColorVariant[] = [];

  if (fs.existsSync(contentsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(contentsPath, 'utf8')) as {
        colors?: Array<{
          idiom?: string;
          appearances?: Array<{ appearance?: string; value?: string }>;
          color?: Record<string, unknown>;
        }>;
      };

      for (const entry of parsed.colors ?? []) {
        if (!entry || typeof entry !== 'object' || !entry.color || typeof entry.color !== 'object') {
          continue;
        }
        const components = parseColorEntryComponents(entry.color);
        if (!components) continue;

        variants.push({
          ...parseCatalogAppearances(entry),
          idiom: typeof entry.idiom === 'string' ? entry.idiom : null,
          components,
        });
      }
    } catch {
      // Malformed Contents.json -> return colorset with empty variants rather than crashing scan
    }
  }

  const shownOn = (idiom: CatalogRequest['idiom']) => {
    const [light, dark] = (['light', 'dark'] as const).map(
      (style) => pickCatalogVariant(variants, { idiom, scale: 3, style }, { needsAny: true })?.components ?? null
    );
    return { light: light ?? null, dark: dark === light ? null : (dark ?? null) };
  };
  const phone = shownOn('iphone');
  const pad = shownOn('ipad');

  return {
    name: logicalName,
    baseName,
    namespacePath: [...namespacePath],
    colorsetDir,
    relativePath,
    ...phone,
    ...(pad.light !== phone.light || pad.dark !== phone.dark ? { pad } : {}),
    variants,
  };
}

function formatFloat(n: number): string {
  if (!Number.isFinite(n)) return '0.0';
  const rounded = Math.round(n * 1_000_000) / 1_000_000;
  const str = String(rounded);
  return str.includes('.') ? str : `${str}.0`;
}

function emitUIColorExpression(components: ScannedAssetColorComponents): string {
  const r = formatFloat(components.red);
  const g = formatFloat(components.green);
  const b = formatFloat(components.blue);
  const a = formatFloat(components.alpha);
  if (components.colorSpace === 'display-p3') {
    return `UIColor(displayP3Red: ${r}, green: ${g}, blue: ${b}, alpha: ${a})`;
  }
  return `UIColor(red: ${r}, green: ${g}, blue: ${b}, alpha: ${a})`;
}

function emitColorsetUIColorExpression(colorset: ScannedAssetColorset): string {
  const shown = ({ light, dark }: Pick<ScannedAssetColorset, 'light' | 'dark'>) => {
    if (!light) return 'UIColor.clear';
    const lightExpr = emitUIColorExpression(light);
    const darkExpr = dark ? emitUIColorExpression(dark) : lightExpr;
    return darkExpr === lightExpr ? lightExpr : `(traits.userInterfaceStyle == .dark ? ${darkExpr} : ${lightExpr})`;
  };
  const phone = shown(colorset);
  const pad = colorset.pad ? shown(colorset.pad) : phone;
  // SwiftUI resolves a colour for a style alone, so the device comes from the screen's traits then.
  const idiom = '(traits.userInterfaceIdiom == .unspecified ? UITraitCollection.current : traits).userInterfaceIdiom';
  const value = pad === phone ? phone : `(${idiom} == .pad ? ${pad} : ${phone})`;
  return value.includes('traits.') ? `UIColor(dynamicProvider: { traits in ${value} })` : value;
}

function emitLegacyColorExpression(colorset: ScannedAssetColorset): string {
  const c = colorset.light;
  if (!c) return 'Color.clear';
  return `Color(red: ${formatFloat(c.red)}, green: ${formatFloat(c.green)}, blue: ${formatFloat(c.blue)}, opacity: ${formatFloat(c.alpha)})`;
}

interface AllocatedSymbol<T> {
  item: T;
  logicalName: string;
  flatId: string;
  flatEscaped: string;
  namespacePath: string[];
  leafId: string;
  leafEscaped: string;
}

function allocateSymbols<T extends { name: string; baseName?: string; namespacePath?: string[] }>(
  items: readonly T[],
  reservedIdentifiers: ReadonlySet<string> = new Set(['name'])
): AllocatedSymbol<T>[] {
  const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name));
  const usedFlat = new Set<string>(reservedIdentifiers);
  const out: AllocatedSymbol<T>[] = [];

  for (const item of sorted) {
    const base = sanitizeSwiftAssetIdentifier(item.name);
    let flatId = base.identifier;
    let suffix = 2;
    while (usedFlat.has(flatId)) {
      flatId = `${base.identifier}${suffix}`;
      suffix += 1;
    }
    usedFlat.add(flatId);
    const flatEscaped = SWIFT_KEYWORDS.has(flatId) ? `\`${flatId}\`` : flatId;

    const nsPath = item.namespacePath ?? [];
    const leafRaw = item.baseName ?? item.name.split('/').pop() ?? item.name;
    const leaf = sanitizeSwiftAssetIdentifier(leafRaw);

    out.push({
      item,
      logicalName: item.name,
      flatId,
      flatEscaped,
      namespacePath: nsPath,
      leafId: leaf.identifier,
      leafEscaped: leaf.escaped,
    });
  }

  return out;
}

interface NamespaceNode<T> {
  segment: string;
  typeEscaped: string;
  children: Map<string, NamespaceNode<T>>;
  leaves: AllocatedSymbol<T>[];
}

function buildNamespaceTree<T>(symbols: readonly AllocatedSymbol<T>[]): Map<string, NamespaceNode<T>> {
  const roots = new Map<string, NamespaceNode<T>>();
  for (const sym of symbols) {
    if (sym.namespacePath.length === 0) continue;
    let currentMap = roots;
    let currentNode: NamespaceNode<T> | null = null;
    for (const seg of sym.namespacePath) {
      const sanitized = sanitizeSwiftNamespaceIdentifier(seg);
      let node = currentMap.get(sanitized.identifier);
      if (!node) {
        node = {
          segment: seg,
          typeEscaped: sanitized.escaped,
          children: new Map(),
          leaves: [],
        };
        currentMap.set(sanitized.identifier, node);
      }
      currentNode = node;
      currentMap = node.children;
    }
    if (currentNode) {
      currentNode.leaves.push(sym);
    }
  }
  return roots;
}

function emitNamespaceTree<T>(
  nodes: Map<string, NamespaceNode<T>>,
  indent: string,
  renderLeaf: (sym: AllocatedSymbol<T>, indent: string) => string
): string[] {
  const lines: string[] = [];
  const sortedKeys = Array.from(nodes.keys()).sort((a, b) => a.localeCompare(b));
  for (const key of sortedKeys) {
    const node = nodes.get(key)!;
    lines.push(`${indent}public enum ${node.typeEscaped} {`);
    const usedLeaves = new Set<string>();
    for (const leaf of node.leaves) {
      let leafId = leaf.leafId;
      let suffix = 2;
      while (usedLeaves.has(leafId)) {
        leafId = `${leaf.leafId}${suffix}`;
        suffix += 1;
      }
      usedLeaves.add(leafId);
      const leafEscaped = SWIFT_KEYWORDS.has(leafId) ? `\`${leafId}\`` : leafId;
      lines.push(renderLeaf({ ...leaf, leafId, leafEscaped }, `${indent}    `));
    }
    if (node.children.size > 0) {
      lines.push(...emitNamespaceTree(node.children, `${indent}    `, renderLeaf));
    }
    lines.push(`${indent}}`);
  }
  return lines;
}

/**
 * Generates Xcode 15/16-compatible `GeneratedAssetSymbols.swift` source code
 * from scanned `.xcassets` colorsets and imagesets.
 *
 * Returns `null` when the project has neither colorsets nor imagesets.
 */
export function generateAssetSymbolsSwift(
  input: AssetSymbolCodegenInput,
  options: AssetSymbolCodegenOptions = {}
): string | null {
  const pipeline = options.pipeline ?? 'framework';
  const colorsets = input.assetColorsets ?? [];
  const imagesets = input.assetImagesets ?? [];

  const declaresSymbols = options.declaresSymbols ?? true;
  if (colorsets.length === 0 && (imagesets.length === 0 || !declaresSymbols)) {
    return null;
  }

  const colorSymbols = allocateSymbols(colorsets);
  const imageSymbols = allocateSymbols(imagesets);
  const colorNsTree = buildNamespaceTree(colorSymbols);
  const imageNsTree = buildNamespaceTree(imageSymbols);

  const lines: string[] = [
    '// Auto-generated by OpenPeach from Xcode .xcassets catalogs. Do not edit.',
    'import Foundation',
    '#if canImport(SwiftUI)',
    'import SwiftUI',
    '#endif',
  ];

  if (pipeline === 'framework') {
    lines.push('#if canImport(UIKit)', 'import UIKit', '#endif');
  }
  lines.push('');

  // MARK: - ColorResource, Color, ShapeStyle, UIColor
  if (colorSymbols.length > 0) {
    if (pipeline === 'framework') {
      lines.push('#if canImport(UIKit)');
      lines.push('public enum _OpenPeachGeneratedColorCatalog {');
      lines.push('    public static func registerAll() {');
      for (const sym of colorSymbols) {
        const escapedName = escapeSwiftStringLiteral(sym.logicalName);
        const uiColorExpr = emitColorsetUIColorExpression(sym.item);
        lines.push(`        UIColor._openPeachRegisterNamedColor("${escapedName}", color: ${uiColorExpr})`);
      }
      lines.push('    }');
      lines.push('}');
      // `Color("name")` runs in the SDK, which knows no app code, so the module registers its colours before `main`.
      lines.push('#if arch(wasm32)');
      lines.push('@used @section(".init_array")');
      lines.push('let _openPeachRegisterCatalogColors: @convention(c) () -> Void = { _OpenPeachGeneratedColorCatalog.registerAll() }');
      lines.push('#endif');
      lines.push('#endif');
      lines.push('');
    }
    if (!declaresSymbols) return lines.join('\n');

    lines.push('#if canImport(SwiftUI)');
    lines.push('extension ColorResource {');
    for (const sym of colorSymbols) {
      const escapedName = escapeSwiftStringLiteral(sym.logicalName);
      if (pipeline === 'framework') {
        const uiColorExpr = emitColorsetUIColorExpression(sym.item);
        lines.push(`    /// Asset catalog color \`${sym.logicalName}\`.`);
        lines.push(`    public static let ${sym.flatEscaped}: ColorResource = {`);
        lines.push(`        let resolved = ${uiColorExpr}`);
        lines.push(`        UIColor._openPeachRegisterNamedColor("${escapedName}", color: resolved)`);
        lines.push(`        return ColorResource(name: "${escapedName}", bundle: .main, _openPeachColor: resolved)`);
        lines.push('    }()');
      } else {
        const colorExpr = emitLegacyColorExpression(sym.item);
        lines.push(`    /// Asset catalog color \`${sym.logicalName}\`.`);
        lines.push(
          `    public static let ${sym.flatEscaped} = ColorResource(name: "${escapedName}", _openPeachColor: ${colorExpr})`
        );
      }
    }
    if (colorNsTree.size > 0) {
      lines.push('');
      lines.push(
        ...emitNamespaceTree(colorNsTree, '    ', (sym, indent) =>
          `${indent}public static let ${sym.leafEscaped}: ColorResource = ColorResource.${sym.flatEscaped}`
        )
      );
    }
    lines.push('}');
    lines.push('');

    // SwiftUI.Color static symbol extensions (skipping built-in and user-declared Color statics to avoid shadowing/redeclaration)
    const safeColorStatics = colorSymbols.filter(
      (s) => !BUILTIN_SWIFTUI_COLOR_STATICS.has(s.flatId) && !options.existingColorStaticNames?.has(s.flatId)
    );
    if (safeColorStatics.length > 0 || colorNsTree.size > 0) {
      lines.push('extension SwiftUI.Color {');
      for (const sym of safeColorStatics) {
        lines.push(`    public static var ${sym.flatEscaped}: SwiftUI.Color { SwiftUI.Color(ColorResource.${sym.flatEscaped}) }`);
      }
      if (colorNsTree.size > 0) {
        lines.push('');
        lines.push(
          ...emitNamespaceTree(colorNsTree, '    ', (sym, indent) =>
            `${indent}public static var ${sym.leafEscaped}: SwiftUI.Color { SwiftUI.Color(ColorResource.${sym.flatEscaped}) }`
          )
        );
      }
      lines.push('}');
      lines.push('');

      if (safeColorStatics.length > 0) {
        lines.push('extension SwiftUI.ShapeStyle where Self == SwiftUI.Color {');
        for (const sym of safeColorStatics) {
          lines.push(
            `    public static var ${sym.flatEscaped}: SwiftUI.Color { SwiftUI.Color(ColorResource.${sym.flatEscaped}) }`
          );
        }
        lines.push('}');
        lines.push('');
      }
    }
    lines.push('#endif');
    lines.push('');

    if (pipeline === 'framework') {
      lines.push('#if canImport(UIKit) && canImport(SwiftUI)');
      lines.push('extension UIKit.UIColor {');
      lines.push('    public convenience init(resource: SwiftUI.ColorResource) {');
      lines.push('        let resolved = resource._openPeachColor');
      lines.push('            ?? UIKit.UIColor._openPeachResolveNamedColor(resource.name)');
      lines.push('            ?? .label');
      lines.push('        self.init(dynamicProvider: { traits in');
      lines.push('            resolved.resolvedColor(with: traits)');
      lines.push('        })');
      lines.push('    }');
      lines.push('}');
      lines.push('#endif');
      lines.push('');
    }
  }

  // MARK: - ImageResource & Image
  if (imageSymbols.length > 0) {
    lines.push('#if canImport(SwiftUI)');
    lines.push('extension ImageResource {');
    for (const sym of imageSymbols) {
      const escapedName = escapeSwiftStringLiteral(sym.logicalName);
      lines.push(`    /// Asset catalog image \`${sym.logicalName}\`.`);
      if (pipeline === 'framework') {
        lines.push(`    public static let ${sym.flatEscaped} = ImageResource(name: "${escapedName}", bundle: .main)`);
      } else {
        lines.push(`    public static let ${sym.flatEscaped} = ImageResource(name: "${escapedName}")`);
      }
    }
    if (imageNsTree.size > 0) {
      lines.push('');
      lines.push(
        ...emitNamespaceTree(imageNsTree, '    ', (sym, indent) =>
          `${indent}public static let ${sym.leafEscaped}: ImageResource = ImageResource.${sym.flatEscaped}`
        )
      );
    }
    lines.push('}');
    lines.push('');

    lines.push('extension SwiftUI.Image {');
    for (const sym of imageSymbols) {
      if (options.existingImageStaticNames?.has(sym.flatId)) continue;
      lines.push(`    public static var ${sym.flatEscaped}: SwiftUI.Image { SwiftUI.Image(ImageResource.${sym.flatEscaped}) }`);
    }
    if (imageNsTree.size > 0) {
      lines.push('');
      lines.push(
        ...emitNamespaceTree(imageNsTree, '    ', (sym, indent) =>
          `${indent}public static var ${sym.leafEscaped}: SwiftUI.Image { SwiftUI.Image(ImageResource.${sym.flatEscaped}) }`
        )
      );
    }
    lines.push('}');
    lines.push('#endif');
    lines.push('');
  }

  return lines.join('\n');
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const SVG_TYPE = 'image/svg+xml';
/** One point in size, because an image of size 0 is one the browser refuses. */
const EMPTY_SVG = `<svg xmlns="${SVG_NAMESPACE}" width="1" height="1"/>`;
const XML_NAME = '[\\p{L}_:][\\p{L}\\p{N}\\p{M}_:.\\-\u00b7]*';
/** The markup XML 1.0 allows inside a document, one alternative per construct; `name` starts a tag. */
const XML_MARKUP = new RegExp(
  '<!--(?:(?!--)[\\s\\S])*-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<\\?(?!xml\\s)[\\s\\S]*?\\?>|' +
    '(?<doctype><!DOCTYPE(?:[^\\[>"\']|"[^"]*"|\'[^\']*\')*(?:\\[(?<subset>[\\s\\S]*?)\\]\\s*)?>)|' +
    `</(?<close>${XML_NAME})\\s*>|` +
    `<(?<open>${XML_NAME})(?<attributes>(?:\\s+${XML_NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(?<empty>/?)>|` +
    '(?<text>[^<]+)',
  'uy'
);

/**
 * Why a browser refuses to show an SVG file, or null when it can. An image that is not well-formed XML
 * fails as a whole, unlike the same markup inside an HTML page.
 */
export function svgProblem(svg: string): string | null {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(svg)) return 'a character XML does not allow';
  const source = svg.replace(/^\uFEFF/, '').replace(/^<\?xml\s[^?]*\?>/, '');
  const entities = new Map([['lt', '<'], ['gt', '>'], ['amp', '&'], ['quot', '"'], ['apos', "'"]]);
  const undefinedEntity = (text: string) => {
    for (const [entity, name] of text.matchAll(/&(?:#\d+;|#x[\da-f]+;|([^;&\s]+);)?/giu)) {
      if (entity === '&' || (name !== undefined && !entities.has(name))) return `undefined entity "${entity}"`;
    }
    return null;
  };
  const open: Array<{ name: string; prefixes: ReadonlyMap<string, string> }> = [];
  let hasRoot = false;
  XML_MARKUP.lastIndex = 0;
  while (XML_MARKUP.lastIndex < source.length) {
    const at = XML_MARKUP.lastIndex;
    const found = XML_MARKUP.exec(source)?.groups;
    const parent = open.at(-1);
    if (!found) return `malformed markup at character ${at}`;
    if (found['doctype'] !== undefined) {
      if (hasRoot) return 'a DOCTYPE after the root element';
      for (const [, name, double, single] of (found['subset'] ?? '').matchAll(/<!ENTITY\s+([^\s%]+)\s+(?:"([^"]*)"|'([^']*)')/g)) {
        entities.set(name!, double ?? single ?? '');
      }
    } else if (found['close'] !== undefined) {
      if (found['close'] !== parent?.name) return `</${found['close']}> closes ${parent ? `<${parent.name}>` : 'nothing'}`;
      open.pop();
    } else if (found['open'] !== undefined) {
      const name = found['open'];
      if (!parent && hasRoot) return 'more than one root element';
      const attributes = new Map<string, string>();
      for (const [, key, double, single] of found['attributes']!.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const value = double ?? single ?? '';
        const problem = undefinedEntity(value) ?? (attributes.has(key!) ? `duplicate attribute "${key}"` : null);
        if (problem) return problem;
        attributes.set(key!, value.replace(/&([^;&#]+);/g, (_, entity: string) => entities.get(entity)!));
      }
      const prefixes = new Map(parent?.prefixes ?? [['xml', 'http://www.w3.org/XML/1998/namespace']]);
      for (const [key, value] of attributes) {
        if (key === 'xmlns') prefixes.set('', value);
        else if (key.startsWith('xmlns:')) prefixes.set(key.slice('xmlns:'.length), value);
      }
      const prefixOf = (qualified: string) => (qualified.includes(':') ? qualified.slice(0, qualified.indexOf(':')) : '');
      const undeclared = [name, ...attributes.keys()].map(prefixOf).find((p) => p !== '' && p !== 'xmlns' && !prefixes.has(p));
      if (undeclared !== undefined) return `undeclared namespace prefix "${undeclared}"`;
      if (!hasRoot && (name.replace(/^.*:/, '') !== 'svg' || prefixes.get(prefixOf(name)) !== SVG_NAMESPACE)) {
        return `the root element is not <svg xmlns="${SVG_NAMESPACE}">`;
      }
      hasRoot = true;
      if (found['empty'] === '') open.push({ name, prefixes });
    } else if (found['text'] !== undefined) {
      if (!parent && found['text'].trim() !== '') return 'text outside the root element';
      const problem = undefinedEntity(found['text']);
      if (problem) return problem;
    }
  }
  const unclosed = open.at(-1);
  if (unclosed) return `<${unclosed.name}> is never closed`;
  return hasRoot ? null : 'the file is empty';
}

/**
 * An SVG's root tag with explicit `width` and `height`. Xcode sizes a vector image by its viewBox when
 * those are missing or relative, while a browser falls back to 150 points or to the page's width. A file
 * no browser can show becomes an empty image; the catalog scan warns about it by name.
 */
export function svgWithIntrinsicSize(svg: string): string {
  if (svgProblem(svg) !== null) return EMPTY_SVG;
  return svg.replace(/<svg\b[^>]*>/, (root) => {
    const absolute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']\\s*[\\d.]+(?:px|pt)?\\s*["']`).test(root);
    if (absolute('width') && absolute('height')) return root;
    const viewBox = /\sviewBox\s*=\s*["']\s*([^"']+?)\s*["']/.exec(root)?.[1]?.split(/[\s,]+/);
    if (viewBox?.length !== 4) return root;
    const unsized = root.replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
    return unsized.replace('<svg', `<svg width="${viewBox[2]}" height="${viewBox[3]}"`);
  });
}

/** Files already reported as unreadable, by path and modification time. */
const reportedImages = new Set<string>();

/**
 * What the page gets for a catalog image. The page stops the app when the browser cannot decode one, so a
 * file neither it nor Skia can read, a cut-off PNG or a PDF for example, is served as an empty image.
 */
export async function readCatalogImage(filePath: string): Promise<{ body: Uint8Array<ArrayBuffer> | string; contentType: string }> {
  if (/\.svg$/i.test(filePath)) return { body: svgWithIntrinsicSize(fs.readFileSync(filePath, 'utf8')), contentType: SVG_TYPE };
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const { decodesAsImage } = await import('./skia-renderer.ts');
  if (await decodesAsImage(bytes)) return { body: bytes, contentType: Bun.file(filePath).type };
  const version = `${filePath}@${fs.statSync(filePath).mtimeMs}`;
  if (!reportedImages.has(version)) {
    reportedImages.add(version);
    console.warn(`[openpeach] image "${filePath}" stays blank, because it is damaged or in a format browsers cannot show`);
  }
  return { body: EMPTY_SVG, contentType: SVG_TYPE };
}

/** Whether an imageset's `Contents.json` asks for template rendering ("Render As: Template Image"). */
export function isTemplateImageset(imagesetDir: string): boolean {
  const contentsPath = path.join(imagesetDir, 'Contents.json');
  if (!fs.existsSync(contentsPath)) return false;
  const contents = JSON.parse(fs.readFileSync(contentsPath, 'utf8')) as {
    properties?: { 'template-rendering-intent'?: string };
  };
  return contents.properties?.['template-rendering-intent'] === 'template';
}
