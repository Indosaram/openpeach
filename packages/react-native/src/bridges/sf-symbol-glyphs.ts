/**
 * SF Symbol glyph lookup for the expo-symbols and expo-router NativeTabs shims.
 *
 * Every symbol the iOS 27.2 runtime ships is stored in `generated/sf-symbols/`
 * (`sf-symbol-extract.swift`, packed by `sf-symbol-pack.ts`, and read lazily by
 * `generated/sf-symbols.ts`). Each entry is the UIImage size in points and the
 * glyph outline in that image's point space:
 *   - `symbol-view`: `UIImage(systemName:)` with `pointSize: 14, weight: .regular, scale: .default`
 *   - `tab-bar`: floating `UITabBar` `_UITabButton` with `pointSize: 18, weight: .medium, scale: .large`
 *
 * This module stays browser-safe so `expo-router.ts` can be bundled for `target: 'browser'`
 * without statically pulling in Node-only modules (`node:zlib`, `node:path`, `node:crypto`).
 */
export interface SfSymbolGlyph {
  width: number;
  height: number;
  d: string;
}

export type SfSymbolSet = 'symbol-view' | 'tab-bar';

type SfSymbolLookup = (set: SfSymbolSet, name: string) => SfSymbolGlyph | undefined;

let cachedLookup: SfSymbolLookup | null | undefined;

function getGeneratedSfSymbolLookup(): SfSymbolLookup | null {
  if (cachedLookup !== undefined) return cachedLookup;
  if (typeof process === 'undefined' || typeof require !== 'function') {
    cachedLookup = null;
    return cachedLookup;
  }
  try {
    // Dynamic specifier prevents browser bundlers from statically pulling in Node-only modules.
    const specifier = ['./generated', 'sf-symbols.ts'].join('/');
    const mod = require(specifier) as { sfSymbolGlyph?: SfSymbolLookup };
    cachedLookup = typeof mod?.sfSymbolGlyph === 'function' ? mod.sfSymbolGlyph : null;
  } catch {
    cachedLookup = null;
  }
  return cachedLookup;
}

/** Looks up an SF Symbol glyph from the generated iOS 27.2 symbol set (including legacy aliases). */
export function getSfSymbolGlyph(set: SfSymbolSet, name: string): SfSymbolGlyph | undefined {
  return getGeneratedSfSymbolLookup()?.(set, name);
}

/** Looks up an SF Symbol glyph configured for the iOS 26+ floating `UITabBar`. */
export function getTabBarSfSymbolGlyph(name: string): SfSymbolGlyph | undefined {
  return getSfSymbolGlyph('tab-bar', name);
}
