import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSfSymbolGlyph, getTabBarSfSymbolGlyph } from '../src/runtime/sf-symbol-glyphs.ts';
import {
  referencedSfSymbolNames,
  sfSymbolGlyph,
  sfSymbolGlyphs,
  sfSymbolSetInfo,
} from '../src/runtime/generated/sf-symbols.ts';

const CORE_GLYPHS_NAME_COUNT = 9649; // name_availability.plist of the iOS 27.2 (24B8117) runtime

describe('SF Symbols generated from the iOS 27.2 runtime', () => {
  test('both sets hold every symbol name the runtime ships, all resolved by UIKit', () => {
    for (const set of ['symbol-view', 'tab-bar'] as const) {
      const info = sfSymbolSetInfo(set);
      expect(info.runtime).toBe('iOS 27.2');
      expect(info.symbolCount).toBe(CORE_GLYPHS_NAME_COUNT);
      expect(info.missing).toEqual([]);
    }
    expect(sfSymbolSetInfo('symbol-view').configuration).toEqual({
      pointSize: 14,
      weight: 'regular',
      scale: 'default',
      rendering: 'monochrome',
    });
    expect(sfSymbolSetInfo('tab-bar').configuration).toEqual({
      pointSize: 18,
      weight: 'medium',
      scale: 'large',
      rendering: 'monochrome',
    });
  });

  test('runtime lookup resolves both symbol-view and tab-bar glyphs from the generated sets', () => {
    for (const name of ['house.fill', 'info.circle.fill', 'gearshape.fill', 'bell.badge', 'star.fill']) {
      const symbolViewGlyph = getSfSymbolGlyph('symbol-view', name);
      expect(symbolViewGlyph).toEqual(sfSymbolGlyph('symbol-view', name));
      expect(symbolViewGlyph?.d.startsWith('M')).toBe(true);

      const tabBarGlyph = getTabBarSfSymbolGlyph(name);
      expect(tabBarGlyph).toEqual(sfSymbolGlyph('tab-bar', name));
      expect(tabBarGlyph?.d.startsWith('M')).toBe(true);
    }
    expect(getSfSymbolGlyph('symbol-view', 'not.a.symbol')).toBeUndefined();
    expect(getTabBarSfSymbolGlyph('not.a.symbol')).toBeUndefined();
  });

  test('legacy alias names resolve to their canonical symbol', () => {
    const aliases = JSON.parse(
      readFileSync(join(import.meta.dir, '../src/runtime/generated/sf-symbols/aliases.json'), 'utf8')
    ) as Record<string, string>;
    const [alias, canonical] = Object.entries(aliases).find(([, c]) => sfSymbolGlyph('symbol-view', c))!;
    expect(sfSymbolGlyph('symbol-view', alias)).toEqual(sfSymbolGlyph('symbol-view', canonical));
    expect(getTabBarSfSymbolGlyph(alias)).toEqual(sfSymbolGlyph('tab-bar', canonical));
  });

  test('symbols outside the benchmark apps are available and unknown names are not', () => {
    const glyphs = sfSymbolGlyphs('symbol-view', ['gearshape.fill', 'bell.badge', 'not.a.symbol']);
    expect(Object.keys(glyphs)).toEqual(['gearshape.fill', 'bell.badge']);
    expect(glyphs['gearshape.fill']!.d.startsWith('M')).toBe(true);
  });

  test('referenced names are the string literals that are symbols', () => {
    const source = `<SymbolView name="heart.fill" /> <Tab sf={{ default: 'star', selected: "star.fill" }} label="Home" />`;
    expect([...referencedSfSymbolNames([source])].sort()).toEqual(['heart.fill', 'star', 'star.fill']);
  });
});
