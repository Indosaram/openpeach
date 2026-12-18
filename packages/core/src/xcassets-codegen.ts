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

export interface ScannedAssetColorVariant {
  appearance: AssetColorAppearance;
  highContrast: boolean;
  idiom: string | null;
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
  /** Resolved light / universal color components. */
  light: ScannedAssetColorComponents | null;
  /** Resolved dark-mode color components when declared. */
  dark: ScannedAssetColorComponents | null;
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
  pipeline?: 'legacy' | 'framework';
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

function idiomRank(idiom: string | null): number {
  if (idiom === 'universal' || idiom === null) return 3;
  if (idiom === 'iphone') return 2;
  if (idiom === 'ipad') return 1;
  return 0;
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

        let appearance: AssetColorAppearance = 'any';
        let highContrast = false;
        if (Array.isArray(entry.appearances)) {
          for (const app of entry.appearances) {
            if (app?.appearance === 'luminosity') {
              if (app.value === 'dark') appearance = 'dark';
              else if (app.value === 'light') appearance = 'light';
            } else if (app?.appearance === 'contrast' && app.value === 'high') {
              highContrast = true;
            }
          }
        }

        variants.push({
          appearance,
          highContrast,
          idiom: typeof entry.idiom === 'string' ? entry.idiom : null,
          components,
        });
      }
    } catch {
      // Malformed Contents.json -> return colorset with empty variants rather than crashing scan
    }
  }

  const pickBest = (predicate: (v: ScannedAssetColorVariant) => boolean): ScannedAssetColorComponents | null => {
    const candidates = variants.filter(predicate);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      if (a.highContrast !== b.highContrast) return a.highContrast ? 1 : -1;
      return idiomRank(b.idiom) - idiomRank(a.idiom);
    });
    return candidates[0]!.components;
  };

  const light =
    pickBest((v) => v.appearance === 'light') ??
    pickBest((v) => v.appearance === 'any') ??
    pickBest(() => true);
  const dark = pickBest((v) => v.appearance === 'dark');

  return {
    name: logicalName,
    baseName,
    namespacePath: [...namespacePath],
    colorsetDir,
    relativePath,
    light,
    dark,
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
  const light = colorset.light ?? colorset.dark;
  const dark = colorset.dark;
  if (!light) {
    return 'UIColor.label';
  }
  const lightExpr = emitUIColorExpression(light);
  if (!dark) {
    return lightExpr;
  }
  const darkExpr = emitUIColorExpression(dark);
  if (darkExpr === lightExpr) {
    return lightExpr;
  }
  return `UIColor(dynamicProvider: { traits in traits.userInterfaceStyle == .dark ? ${darkExpr} : ${lightExpr} })`;
}

function emitLegacyColorExpression(colorset: ScannedAssetColorset): string {
  const c = colorset.light ?? colorset.dark;
  if (!c) return 'Color.primary';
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

  if (colorsets.length === 0 && imagesets.length === 0) {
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

  if (pipeline === 'legacy') {
    // Legacy OpenPeachSwiftUI does not define ColorResource/ImageResource natively.
    lines.push(
      '#if canImport(SwiftUI)',
      'public struct ColorResource: Equatable, Hashable, Sendable {',
      '    public let name: String',
      '    public let _openPeachColor: Color',
      '',
      '    public init(name: String, _openPeachColor: Color = .primary) {',
      '        self.name = name',
      '        self._openPeachColor = _openPeachColor',
      '    }',
      '',
      '    public static func == (lhs: ColorResource, rhs: ColorResource) -> Bool { lhs.name == rhs.name }',
      '    public func hash(into hasher: inout Hasher) { hasher.combine(name) }',
      '}',
      '',
      'public struct ImageResource: Equatable, Hashable, Sendable {',
      '    public let name: String',
      '    public init(name: String) { self.name = name }',
      '}',
      '',
      'extension SwiftUI.Color {',
      '    public init(_ resource: ColorResource) { self = resource._openPeachColor }',
      '}',
      '',
      'extension SwiftUI.Image {',
      '    public init(_ resource: ImageResource) { self.init(resource.name) }',
      '}',
      '#endif',
      ''
    );
  }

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
      lines.push('#endif');
      lines.push('');
    }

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

    // SwiftUI.Color static symbol extensions (skipping built-in Color statics to avoid shadowing)
    const safeColorStatics = colorSymbols.filter((s) => !BUILTIN_SWIFTUI_COLOR_STATICS.has(s.flatId));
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
