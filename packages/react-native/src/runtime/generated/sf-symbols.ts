/**
 * Lazy access to every SF Symbol the iOS 27.2 runtime ships, as extracted by
 * packages/react-native/native/sf-symbol-extract.swift and packed by sf-symbol-pack.ts.
 *
 * Node/Bun only (reads the packed shards from disk); bundle builders call it to embed just the
 * glyphs an app references.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { resolvePackageRoot } from '../../../../core/src/package-paths.ts';
import type { SfSymbolGlyph } from '../sf-symbol-glyphs.ts';
import { sourceStringLiterals } from '../vector-icon-glyphs.ts';

/** `symbol-view`: expo-symbols SymbolView (14 pt, regular). `tab-bar`: floating UITabBar items (18 pt, medium, large). */
export type SfSymbolSet = 'symbol-view' | 'tab-bar';

export interface SfSymbolSetInfo {
  source: string;
  runtime: string;
  device: string;
  configuration: Record<string, string | number>;
  symbolCount: number;
  missing: string[];
  /** Mean coverage difference against UIKit's own raster, for symbols above 0.001. */
  residual: Record<string, number>;
  shards: string[];
}

const ROOT = (() => {
  const local = join(import.meta.dir, 'sf-symbols');
  if (existsSync(local)) return local;
  return join(resolvePackageRoot(), 'packages/react-native/src/runtime/generated/sf-symbols');
})();
const infoCache = new Map<SfSymbolSet, SfSymbolSetInfo>();
const shardCache = new Map<string, Record<string, [number, number, string]>>();
let aliasCache: Record<string, string> | undefined;

export function sfSymbolSetInfo(set: SfSymbolSet): SfSymbolSetInfo {
  let info = infoCache.get(set);
  if (!info) {
    info = JSON.parse(readFileSync(join(ROOT, set, 'index.json'), 'utf8')) as SfSymbolSetInfo;
    infoCache.set(set, info);
  }
  return info;
}

function aliases(): Record<string, string> {
  aliasCache ??= JSON.parse(readFileSync(join(ROOT, 'aliases.json'), 'utf8')) as Record<string, string>;
  return aliasCache;
}

function shard(set: SfSymbolSet, key: string): Record<string, [number, number, string]> | undefined {
  if (!sfSymbolSetInfo(set).shards.includes(key)) return undefined;
  const cacheKey = `${set}/${key}`;
  let entries = shardCache.get(cacheKey);
  if (!entries) {
    entries = JSON.parse(gunzipSync(readFileSync(join(ROOT, set, `${key}.json.gz`))).toString('utf8')) as Record<
      string,
      [number, number, string]
    >;
    shardCache.set(cacheKey, entries);
  }
  return entries;
}

/** The glyph UIImage(systemName:) draws for `name` (legacy alias names included), or undefined. */
export function sfSymbolGlyph(set: SfSymbolSet, name: string): SfSymbolGlyph | undefined {
  const canonical = aliases()[name] ?? name;
  const entry = canonical ? shard(set, canonical[0]!)?.[canonical] : undefined;
  return entry ? { width: entry[0], height: entry[1], d: entry[2] } : undefined;
}

/** The glyphs for those of `names` that are SF Symbols, keyed by the requested name. */
export function sfSymbolGlyphs(set: SfSymbolSet, names: Iterable<string>): Record<string, SfSymbolGlyph> {
  const out: Record<string, SfSymbolGlyph> = {};
  for (const name of names) {
    const glyph = sfSymbolGlyph(set, name);
    if (glyph) out[name] = glyph;
  }
  return out;
}

/** Every string literal in `sources` that names an SF Symbol. */
export function referencedSfSymbolNames(sources: Iterable<string>): Set<string> {
  const names = new Set<string>();
  for (const literal of sourceStringLiterals(sources)) {
    if (sfSymbolGlyph('symbol-view', literal)) names.add(literal);
  }
  return names;
}
