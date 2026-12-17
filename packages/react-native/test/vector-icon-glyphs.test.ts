import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  VECTOR_ICON_FONTS,
  expoVectorIconsRange,
  generatedVectorIconFont,
  generatedVectorIconPackage,
  generatedVectorIconVersion,
  readVectorIconFont,
  sourceStringLiterals,
  vectorIconFamilySources,
  type VectorIconFont,
} from '../src/bridges/vector-icon-glyphs.ts';

const FIXTURE = join(import.meta.dir, 'fixtures/react-native-vector-icons');

function pinnedPackage(font: VectorIconFont): [string, string] {
  const spec = font.source.split(' ')[0]!;
  const at = spec.lastIndexOf('@');
  return [spec.slice(0, at), spec.slice(at + 1)];
}

describe('vector icon glyphs from the shipped fonts', () => {
  test('the glyphs the shim embeds are the generated ones', () => {
    for (const [family, pinned] of Object.entries(VECTOR_ICON_FONTS)) {
      const [pkg, version] = pinnedPackage(pinned);
      const font = generatedVectorIconFont(pkg, version, family, 'default', Object.keys(pinned.glyphs));
      expect({ ...font, source: pinned.source }).toEqual(pinned);
    }
  });

  test('every family of each generated package is present', () => {
    const families = Object.keys(generatedVectorIconPackage('@expo/vector-icons', '15.1.1').families).sort();
    expect(families).toEqual([
      'AntDesign',
      'Entypo',
      'EvilIcons',
      'Feather',
      'FontAwesome',
      'FontAwesome5',
      'FontAwesome6',
      'Fontisto',
      'Foundation',
      'Ionicons',
      'MaterialCommunityIcons',
      'MaterialIcons',
      'Octicons',
      'SimpleLineIcons',
      'Zocial',
    ]);
    const ionicons = generatedVectorIconFont('@expo/vector-icons', '15.1.1', 'Ionicons')!;
    const glyphmap = Object.keys(ionicons.glyphs);
    expect(glyphmap.length).toBeGreaterThan(1300);
    expect(ionicons.glyphs['logo-github']!.d.startsWith('M')).toBe(true);
    const fa5 = generatedVectorIconPackage('@expo/vector-icons', '15.1.1').families.FontAwesome5!;
    expect(Object.keys(fa5.fonts).sort()).toEqual(['Brand', 'Light', 'Regular', 'Solid']);
    expect(fa5.meta?.solid?.length).toBeGreaterThan(0);
  });

  test('a declared range picks the generated version of its major; Expo SDKs map to their pinned range', () => {
    expect(generatedVectorIconVersion('@expo/vector-icons', '^15.0.2')).toBe('15.1.1');
    expect(generatedVectorIconVersion('@expo/vector-icons', '~14.0.4')).toBe('14.1.0');
    expect(generatedVectorIconVersion('react-native-vector-icons', '^10.0.3')).toBe('10.3.0');
    expect(generatedVectorIconVersion('@expo/vector-icons', '^12.0.0')).toBeUndefined();
    expect(expoVectorIconsRange({ expo: '~49.0.7' })).toBe('^13.0.0');
    expect(expoVectorIconsRange({ expo: '^53.0.0' })).toBe('^14.1.0');
    expect(expoVectorIconsRange({ 'expo-router': '^1.2.0' })).toBe('^13.0.0');
    expect(expoVectorIconsRange({ react: '19.0.0' })).toBeUndefined();
  });

  test('an installed package is read straight from its font files, outline for outline like fontTools', () => {
    // fixtures/react-native-vector-icons: react-native-vector-icons@10.2.0's Feather module, its
    // glyphmap and font cut down to six icons (pyftsubset); fonttools-expected.json is fontTools'
    // SVGPathPen output for that font.
    const sources = vectorIconFamilySources(FIXTURE);
    expect(sources).toEqual({
      Feather: { glyphmap: join(FIXTURE, 'glyphmaps/Feather.json'), fonts: { default: join(FIXTURE, 'Fonts/Feather.ttf') } },
    });
    const font = readVectorIconFont(sources.Feather!.fonts.default!, sources.Feather!.glyphmap, 'fixture');
    const expected = JSON.parse(readFileSync(join(FIXTURE, 'fonttools-expected.json'), 'utf8'));
    expect({
      unitsPerEm: font.unitsPerEm,
      ascender: font.ascender,
      descender: font.descender,
      lineGap: font.lineGap,
      glyphs: font.glyphs,
    }).toEqual(expected);
  });

  test('string literals are collected from sources', () => {
    expect([...sourceStringLiterals([`<Ionicons name="home-outline" /> f('star') \`x\``])]).toEqual([
      'home-outline',
      'star',
      'x',
    ]);
  });
});

