import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  catalogImageFiles,
  generateAssetSymbolsSwift,
  isTemplateImageset,
  parseColorset,
  pickCatalogVariant,
  readCatalogImage,
  sanitizeSwiftAssetIdentifier,
  sanitizeSwiftNamespaceIdentifier,
  svgProblem,
  svgWithIntrinsicSize,
} from '../src/xcassets-codegen.ts';
import {
  classifyNonAppMainEntryFile,
  parsePbxprojTargets,
} from '../src/xcode-targets.ts';
import { encodeRgbaToPng } from '../src/skia-renderer.ts';
import {
  scanAssetCatalog,
  scanSwiftUIProject,
  type ScannedAssetImageset,
} from '../src/swiftui-project-scanner.ts';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder.ts';
import { createBrowserFrameworkRuntime } from '../../web/src/browser-runtime.ts';
import measured from './fixtures/uikit-catalog-variants.json';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

// Minimal valid 1x1 RGBA PNG
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('xcassets identifier sanitization and colorset parsing', () => {
  test('sanitizes hyphenated, spaced, acronym, digit-prefixed, and Swift keyword asset names', () => {
    expect(sanitizeSwiftAssetIdentifier('brand-primary')).toEqual({
      identifier: 'brandPrimary',
      escaped: 'brandPrimary',
    });
    expect(sanitizeSwiftAssetIdentifier('Hero Image 2')).toEqual({
      identifier: 'heroImage2',
      escaped: 'heroImage2',
    });
    expect(sanitizeSwiftAssetIdentifier('URLButton')).toEqual({
      identifier: 'urlButton',
      escaped: 'urlButton',
    });
    expect(sanitizeSwiftAssetIdentifier('123-badge')).toEqual({
      identifier: '_123Badge',
      escaped: '_123Badge',
    });
    expect(sanitizeSwiftAssetIdentifier('default')).toEqual({
      identifier: 'default',
      escaped: '`default`',
    });
    expect(sanitizeSwiftAssetIdentifier('class')).toEqual({
      identifier: 'class',
      escaped: '`class`',
    });
    expect(sanitizeSwiftAssetIdentifier('---')).toEqual({
      identifier: '_asset',
      escaped: '_asset',
    });
    expect(sanitizeSwiftNamespaceIdentifier('brand-colors')).toEqual({
      identifier: 'BrandColors',
      escaped: 'BrandColors',
    });
  });

  test('parses light/dark appearances, hex, 0-255 integers, Display P3, and grayscale colorsets', () => {
    const root = makeTempDir('openpeach-colorset-parse-');

    const dynamicDir = path.join(root, 'Assets.xcassets/brand-primary.colorset');
    writeFile(
      path.join(dynamicDir, 'Contents.json'),
      JSON.stringify({
        colors: [
          {
            idiom: 'universal',
            color: {
              'color-space': 'srgb',
              components: { red: '0.100', green: '0.200', blue: '0.800', alpha: '1.000' },
            },
          },
          {
            idiom: 'universal',
            appearances: [{ appearance: 'luminosity', value: 'dark' }],
            color: {
              'color-space': 'display-p3',
              components: { red: '0xE6', green: '102', blue: '51', alpha: '1.000' },
            },
          },
        ],
        info: { author: 'xcode', version: 1 },
      })
    );

    const parsed = parseColorset(dynamicDir, root);
    expect(parsed).not.toBeNull();
    expect(parsed!.name).toBe('brand-primary');
    expect(parsed!.light).toEqual({
      red: 0.1,
      green: 0.2,
      blue: 0.8,
      alpha: 1,
      colorSpace: 'srgb',
    });
    expect(parsed!.dark).not.toBeNull();
    expect(parsed!.dark!.colorSpace).toBe('display-p3');
    expect(parsed!.dark!.red).toBeCloseTo(0xe6 / 255, 5);
    expect(parsed!.dark!.green).toBeCloseTo(102 / 255, 5);
    expect(parsed!.dark!.blue).toBeCloseTo(51 / 255, 5);

    const grayDir = path.join(root, 'Assets.xcassets/SurfaceGray.colorset');
    writeFile(
      path.join(grayDir, 'Contents.json'),
      JSON.stringify({
        colors: [
          {
            idiom: 'universal',
            color: {
              'color-space': 'gray-gamma-22',
              components: { white: '0.92', alpha: '0.5' },
            },
          },
        ],
      })
    );
    const gray = parseColorset(grayDir, root);
    expect(gray!.light).toEqual({
      red: 0.92,
      green: 0.92,
      blue: 0.92,
      alpha: 0.5,
      colorSpace: 'gray-gamma-22',
    });
  });

  test('deduplicates colliding identifiers and skips shadowing built-in SwiftUI.Color statics', () => {
    const root = makeTempDir('openpeach-codegen-dedup-');
    const c1 = path.join(root, 'Assets.xcassets/brand-primary.colorset');
    const c2 = path.join(root, 'Assets.xcassets/brand_primary.colorset');
    const accent = path.join(root, 'Assets.xcassets/AccentColor.colorset');

    for (const dir of [c1, c2, accent]) {
      writeFile(
        path.join(dir, 'Contents.json'),
        JSON.stringify({
          colors: [
            {
              idiom: 'universal',
              color: {
                'color-space': 'srgb',
                components: { red: '0.2', green: '0.4', blue: '0.6', alpha: '1.0' },
              },
            },
          ],
        })
      );
    }

    const swift = generateAssetSymbolsSwift(
      {
        assetColorsets: [
          parseColorset(c1, root)!,
          parseColorset(c2, root)!,
          parseColorset(accent, root)!,
        ],
        assetImagesets: [],
      },
      { pipeline: 'framework' }
    );

    expect(swift).not.toBeNull();
    expect(swift!).toContain('public static let brandPrimary: ColorResource');
    expect(swift!).toContain('public static let brandPrimary2: ColorResource');
    // AccentColor is generated on ColorResource, but skipped on SwiftUI.Color to avoid shadowing built-in Color.accentColor
    expect(swift!).toContain('public static let accentColor: ColorResource');
    expect(swift!).not.toContain('public static var accentColor: SwiftUI.Color');
  });
});

describe('catalog vector and template images', () => {
  test('an SVG without an absolute size takes its viewBox size, as Xcode gives it', () => {
    const xmlns = 'xmlns="http://www.w3.org/2000/svg"';
    expect(svgWithIntrinsicSize(`<svg ${xmlns} viewBox="0 0 24 12"><g/></svg>`)).toBe(
      `<svg width="24" height="12" ${xmlns} viewBox="0 0 24 12"><g/></svg>`
    );
    expect(svgWithIntrinsicSize(`<svg ${xmlns} width="100%" height="100%" viewBox="0,0,8,9"/>`)).toBe(
      `<svg width="8" height="9" ${xmlns} viewBox="0,0,8,9"/>`
    );
    const sized = `<svg ${xmlns} width="40" height="24px" viewBox="0 0 80 48"/>`;
    expect(svgWithIntrinsicSize(sized)).toBe(sized);
  });

  test('an SVG a browser refuses is served as an empty image, and the catalog scan names it', () => {
    const xmlns = 'xmlns="http://www.w3.org/2000/svg"';
    const illustrator =
      '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "a" "b" [<!ENTITY ns_svg "http://www.w3.org/2000/svg">]><svg xmlns="&ns_svg;" id="a>b"><style>.a > b{}</style></svg>';
    for (const good of [illustrator, `\uFEFF<svg ${xmlns}/>`, '<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:g/></s:svg>']) {
      expect(svgProblem(good)).toBeNull();
    }
    // Chrome's Image.decode() rejects each of these.
    const broken = [
      '', '<svg width="4"/>', `<svg ${xmlns}><g></svg>`, `<svg ${xmlns}><path d="M0`, `<svg ${xmlns}><text>a & b</text></svg>`,
      `<svg ${xmlns}><text>&nbsp;</text></svg>`, `<svg ${xmlns}><use xlink:href="#a"/></svg>`, `<svg ${xmlns} id="a" id="b"/>`,
      `<svg ${xmlns}/><svg ${xmlns}/>`, `\n<?xml version="1.0"?><svg ${xmlns}/>`,
    ];
    for (const svg of broken) {
      expect(svgProblem(svg)).not.toBeNull();
      expect(svgProblem(svgWithIntrinsicSize(svg))).toBeNull();
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-broken-svg-'));
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fs.mkdirSync(path.join(dir, 'Bad.imageset'));
      fs.writeFileSync(path.join(dir, 'Bad.imageset/bad.svg'), '');
      const images: ScannedAssetImageset[] = [];
      scanAssetCatalog(dir, dir, images, []);
      expect(images.map((image) => image.name)).toEqual(['Bad']);
      expect(warn.mock.calls.flat().join()).toContain(path.join(dir, 'Bad.imageset/bad.svg'));
    } finally {
      warn.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the variant without a dark appearance is chosen, whatever the files are called and at any scale', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-appearance-'));
    try {
      const dark = [{ appearance: 'luminosity', value: 'dark' }];
      const set = (name: string, entries: unknown[]) => {
        fs.mkdirSync(path.join(dir, `${name}.imageset`));
        fs.writeFileSync(path.join(dir, `${name}.imageset/Contents.json`), JSON.stringify({ images: entries }));
        for (const file of ['a.png', 'b.png']) fs.writeFileSync(path.join(dir, `${name}.imageset/${file}`), '');
      };
      set('Any', [{ filename: 'a.png', scale: '3x', appearances: dark }, { filename: 'b.png', scale: '2x' }]);
      set('Light', [
        { filename: 'a.png', scale: '1x', appearances: dark },
        { filename: 'b.png', scale: '1x', appearances: [{ appearance: 'luminosity', value: 'light' }] },
      ]);
      const images: ScannedAssetImageset[] = [];
      scanAssetCatalog(dir, dir, images, []);
      expect(images.map((image) => path.basename(image.resolvedPath))).toEqual(['b.png', 'b.png']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('images and colours are chosen among their variants as UIKit chooses them', () => {
    const idioms = { U: 'universal', P: 'iphone', T: 'ipad' } as Record<string, string>;
    const looks = { '-': 'any', l: 'light', d: 'dark' } as const;
    const requests = (['iphone', 'ipad'] as const).flatMap((idiom) =>
      ([2, 3] as const).flatMap((scale) =>
        (['light', 'dark'] as const).flatMap((style) =>
          [false, true].map((highContrast) => ({ idiom, scale, style, highContrast }))
        )
      )
    );
    const wrong: string[] = [];
    for (const [set, images, colors] of measured.sets as Array<[string, string, string]>) {
      const variants = set.split(' ').map((code) => ({
        idiom: idioms[code[0]!]!,
        scale: `${code[1]}x`,
        appearance: looks[code[2] as keyof typeof looks],
        highContrast: code[3] === 'H',
      }));
      const slots = variants.map(({ scale: _, ...slot }) => slot);
      const answers = (pick: (request: (typeof requests)[number]) => number) => requests.map(pick).join(' ');
      const image = answers((request) => variants.indexOf(pickCatalogVariant(variants, request)!));
      const color = answers((request) => slots.indexOf(pickCatalogVariant(slots, request, { needsAny: true })!));
      if (image !== images) wrong.push(`image ${set}: ${image}, UIKit ${images}`);
      if (color !== colors) wrong.push(`color ${set}: ${color}, UIKit ${colors}`);
    }
    expect(measured.sets.length).toBe(80);
    expect(wrong).toEqual([]);
  });

  test('each image is served once, plus once for every device or appearance that shows another file', () => {
    const dir = makeTempDir('openpeach-variants-');
    const dark = [{ appearance: 'luminosity', value: 'dark' }];
    const set = (name: string, entries: Array<{ filename: string; idiom?: string; scale?: string; appearances?: unknown }>) => {
      writeFile(path.join(dir, `${name}.imageset/Contents.json`), JSON.stringify({ images: entries }));
      for (const { filename } of entries) writeFile(path.join(dir, `${name}.imageset`, filename), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    };
    set('One', [{ filename: 'one@2x.png', scale: '2x' }]);
    set('Dark', [
      { filename: 'day.svg', idiom: 'universal' },
      { filename: 'night.svg', idiom: 'universal', appearances: dark },
    ]);
    set('Scales', [
      { filename: 'x2.png', scale: '2x' },
      { filename: 'x3.png', scale: '3x' },
    ]);
    set('Pad', [
      { filename: 'phone.png', idiom: 'iphone', scale: '3x' },
      { filename: 'pad.png', idiom: 'ipad', scale: '2x' },
      { filename: 'pad-night.png', idiom: 'ipad', scale: '2x', appearances: dark },
    ]);
    const images: ScannedAssetImageset[] = [];
    scanAssetCatalog(dir, dir, images, []);
    expect(catalogImageFiles(images).map((file) => [file.name, path.basename(file.path), file.scale])).toEqual([
      ['Dark', 'day.svg', 1],
      ['Dark\u001fdark', 'night.svg', 1],
      ['One', 'one@2x.png', 2],
      ['Pad', 'phone.png', 3],
      ['Pad\u001flight\u001fpad', 'pad.png', 2],
      ['Pad\u001fdark\u001fpad', 'pad-night.png', 2],
      ['Scales', 'x3.png', 3],
      ['Scales\u001f2x', 'x2.png', 2],
    ]);
  });

  test('a colour that differs by device or appearance is generated with all its values', () => {
    const dir = makeTempDir('openpeach-pad-color-');
    const color = (red: string, idiom: string, value?: string) => ({
      idiom,
      ...(value ? { appearances: [{ appearance: 'luminosity', value }] } : {}),
      color: { 'color-space': 'srgb', components: { red, green: '0.0', blue: '0.0', alpha: '1.0' } },
    });
    const generated = (colors: unknown[]) => {
      writeFile(path.join(dir, 'Tint.colorset/Contents.json'), JSON.stringify({ colors }));
      const swift = generateAssetSymbolsSwift({ assetColorsets: [parseColorset(path.join(dir, 'Tint.colorset'), dir)!], assetImagesets: [] })!;
      // The app never names the generated catalog, so its start-up section has to call it.
      expect(swift).toMatch(/@section\("\.init_array"\)\n\s*let \w+: @convention\(c\) \(\) -> Void = \{ _OpenPeachGeneratedColorCatalog\.registerAll\(\) \}/);
      return /_openPeachRegisterNamedColor\("Tint", color: (.*)\)$/m.exec(swift)![1]!;
    };
    // A light value never stands in for a missing dark one: dark falls back to the value for any appearance.
    expect(generated([color('0.1', 'universal'), color('0.2', 'universal', 'light')])).toMatch(/== \.dark \? UIColor\(red: 0\.1.* : UIColor\(red: 0\.2/);
    // The device's own value goes before the universal one.
    expect(generated([color('0.1', 'universal'), color('0.3', 'iphone')])).toMatch(/== \.pad \? UIColor\(red: 0\.1.* : UIColor\(red: 0\.3/);
    // UIKit finds no colour in a set without a value for any appearance.
    expect(generated([color('0.4', 'universal', 'dark')])).toBe('UIColor.clear');
  });

  test('an image file no decoder can read is served as an empty image, with one warning that names it', async () => {
    const dir = makeTempDir('openpeach-corrupt-');
    const png = Buffer.from(await encodeRgbaToPng(new Uint8Array(16).fill(255), 2, 2));
    const files = { 'good.png': png, 'cut.png': png.subarray(0, 33), 'text.png': Buffer.from('not an image'), 'empty.jpg': Buffer.alloc(0) };
    for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), bytes);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await readCatalogImage(path.join(dir, 'good.png'))).toEqual({ body: new Uint8Array(png), contentType: 'image/png' });
      expect(warn).not.toHaveBeenCalled();
      for (const name of ['cut.png', 'text.png', 'empty.jpg']) {
        warn.mockClear();
        const served = await readCatalogImage(path.join(dir, name));
        await readCatalogImage(path.join(dir, name));
        expect(served.contentType).toBe('image/svg+xml');
        expect(svgProblem(String(served.body))).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0])).toContain(path.join(dir, name));
      }
    } finally {
      warn.mockRestore();
    }
  });

  test('template-rendering-intent marks an imageset as a template', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-template-'));
    try {
      expect(isTemplateImageset(dir)).toBe(false);
      fs.writeFileSync(path.join(dir, 'Contents.json'), '{"images":[],"properties":{"template-rendering-intent":"template"}}');
      expect(isTemplateImageset(dir)).toBe(true);
      fs.writeFileSync(path.join(dir, 'Contents.json'), '{"images":[],"properties":{"template-rendering-intent":"original"}}');
      expect(isTemplateImageset(dir)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Xcode multi-target pbxproj parsing and @main isolation', () => {
  test('isolates primary iOS app target from WidgetBundle, WatchApp, and test targets while preserving shared files', () => {
    const root = makeTempDir('openpeach-multitarget-pbx-');

    writeFile(
      path.join(root, 'DemoApp/DemoApp.swift'),
      `import SwiftUI\n@main struct DemoApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n`
    );
    writeFile(
      path.join(root, 'DemoApp/ContentView.swift'),
      `import SwiftUI\nstruct ContentView: View { var body: some View { Text(SharedModel.title) } }\n`
    );
    writeFile(
      path.join(root, 'DemoApp/SharedModel.swift'),
      `struct SharedModel { static let title = "Hello" }\n`
    );
    writeFile(
      path.join(root, 'DemoWidgets/DemoWidgetsBundle.swift'),
      `import WidgetKit\nimport SwiftUI\n@main struct DemoWidgetsBundle: WidgetBundle { var body: some Widget { EmptyWidget() } }\n`
    );
    writeFile(
      path.join(root, 'DemoWatch/DemoWatchApp.swift'),
      `import SwiftUI\n@main struct DemoWatchApp: App { var body: some Scene { WindowGroup { Text("Watch") } } }\n`
    );

    const pbxproj = `// !$*UTF8*$!
{
  archiveVersion = 1;
  objects = {
    /* Begin PBXBuildFile section */
    BF01 /* DemoApp.swift in Sources */ = {isa = PBXBuildFile; fileRef = FR01; };
    BF02 /* ContentView.swift in Sources */ = {isa = PBXBuildFile; fileRef = FR02; };
    BF03 /* SharedModel.swift in Sources */ = {isa = PBXBuildFile; fileRef = FR03; };
    BF04 /* DemoWidgetsBundle.swift in Sources */ = {isa = PBXBuildFile; fileRef = FR04; };
    BF05 /* SharedModel.swift in Widget Sources */ = {isa = PBXBuildFile; fileRef = FR03; };
    BF06 /* DemoWatchApp.swift in Watch Sources */ = {isa = PBXBuildFile; fileRef = FR05; };
    /* End PBXBuildFile section */

    /* Begin PBXFileReference section */
    FR01 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = DemoApp.swift; sourceTree = "<group>"; };
    FR02 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ContentView.swift; sourceTree = "<group>"; };
    FR03 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = SharedModel.swift; sourceTree = "<group>"; };
    FR04 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = DemoWidgetsBundle.swift; sourceTree = "<group>"; };
    FR05 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = DemoWatchApp.swift; sourceTree = "<group>"; };
    /* End PBXFileReference section */

    /* Begin PBXGroup section */
    GR00 = {isa = PBXGroup; children = (GR01, GR02, GR03,); sourceTree = "<group>"; };
    GR01 = {isa = PBXGroup; children = (FR01, FR02, FR03,); path = DemoApp; sourceTree = "<group>"; };
    GR02 = {isa = PBXGroup; children = (FR04,); path = DemoWidgets; sourceTree = "<group>"; };
    GR03 = {isa = PBXGroup; children = (FR05,); path = DemoWatch; sourceTree = "<group>"; };
    /* End PBXGroup section */

    /* Begin PBXSourcesBuildPhase section */
    SP01 = {isa = PBXSourcesBuildPhase; files = (BF01, BF02, BF03,); };
    SP02 = {isa = PBXSourcesBuildPhase; files = (BF04, BF05,); };
    SP03 = {isa = PBXSourcesBuildPhase; files = (BF06,); };
    /* End PBXSourcesBuildPhase section */

    /* Begin XCBuildConfiguration section */
    BC01 = {isa = XCBuildConfiguration; buildSettings = { SDKROOT = iphoneos; }; name = Release; };
    BC02 = {isa = XCBuildConfiguration; buildSettings = { SDKROOT = watchos; }; name = Release; };
    /* End XCBuildConfiguration section */

    /* Begin XCConfigurationList section */
    CL01 = {isa = XCConfigurationList; buildConfigurations = (BC01,); };
    CL02 = {isa = XCConfigurationList; buildConfigurations = (BC02,); };
    /* End XCConfigurationList section */

    /* Begin PBXNativeTarget section */
    NT01 = {
      isa = PBXNativeTarget;
      buildConfigurationList = CL01;
      buildPhases = (SP01,);
      name = DemoApp;
      productName = DemoApp;
      productType = "com.apple.product-type.application";
    };
    NT02 = {
      isa = PBXNativeTarget;
      buildPhases = (SP02,);
      name = DemoWidgetsExtension;
      productName = DemoWidgetsExtension;
      productType = "com.apple.product-type.app-extension";
    };
    NT03 = {
      isa = PBXNativeTarget;
      buildConfigurationList = CL02;
      buildPhases = (SP03,);
      name = DemoWatchApp;
      productName = DemoWatchApp;
      productType = "com.apple.product-type.application";
    };
    /* End PBXNativeTarget section */
  };
}
`;
    writeFile(path.join(root, 'DemoApp.xcodeproj/project.pbxproj'), pbxproj);

    const parsed = parsePbxprojTargets(pbxproj, root);
    expect(parsed.primaryAppTarget?.name).toBe('DemoApp');
    expect(parsed.excludedTargets.map((t) => t.name).sort()).toEqual([
      'DemoWatchApp',
      'DemoWidgetsExtension',
    ]);

    const scan = scanSwiftUIProject(root);
    expect(scan.primaryTargetName).toBe('DemoApp');
    expect(scan.excludedTargetNames).toEqual(['DemoWatchApp', 'DemoWidgetsExtension']);
    expect(scan.appStructName).toBe('DemoApp');

    const relIncluded = scan.swiftSources.map((f) => path.relative(root, f).split(path.sep).join('/'));
    expect(relIncluded).toEqual([
      'DemoApp/ContentView.swift',
      'DemoApp/DemoApp.swift',
      'DemoApp/SharedModel.swift',
    ]);

    const relExcluded = scan.excludedTargetSources.map((f) =>
      path.relative(root, f).split(path.sep).join('/')
    );
    expect(relExcluded).toEqual([
      'DemoWatch/DemoWatchApp.swift',
      'DemoWidgets/DemoWidgetsBundle.swift',
    ]);
  });

  test('classifies and excludes non-app @main WidgetBundle and AppIntentsExtension even without pbxproj', () => {
    expect(
      classifyNonAppMainEntryFile('@main struct MyWidgets: WidgetBundle { var body: some Widget {} }').isNonAppMain
    ).toBe(true);
    expect(
      classifyNonAppMainEntryFile('@main struct MyIntents: AppIntentsExtension {}').isNonAppMain
    ).toBe(true);
    expect(
      classifyNonAppMainEntryFile('@main struct MyApp: App { var body: some Scene {} }').isNonAppMain
    ).toBe(false);

    const root = makeTempDir('openpeach-no-pbx-widget-');
    writeFile(
      path.join(root, 'Sources/MyApp.swift'),
      `import SwiftUI\n@main struct MyApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n`
    );
    writeFile(
      path.join(root, 'Widgets/MyWidgetBundle.swift'),
      `import SwiftUI\n@main struct MyWidgetBundle: WidgetBundle { var body: Int { 0 } }\n`
    );

    const scan = scanSwiftUIProject(root);
    expect(scan.swiftSources.map((f) => path.basename(f))).toEqual(['MyApp.swift']);
    expect(scan.excludedTargetSources.map((f) => path.basename(f))).toEqual(['MyWidgetBundle.swift']);
  });
});

describe('End-to-end SwiftWasm compilation with .xcassets codegen and multi-target @main isolation', () => {
  const sharedE2ECacheRoot = makeTempDir('openpeach-e2e-xcassets-shared-cache-');

  function collectBgColors(node: any, out: number[][] = []): number[][] {
    const bg = node?.style?.backgroundColor ?? node?.backgroundColor;
    if (typeof bg === 'string') {
      const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
        bg.trim()
      );
      if (m) {
        out.push([
          Number(m[1]) / 255,
          Number(m[2]) / 255,
          Number(m[3]) / 255,
          m[4] !== undefined ? Number(m[4]) : 1,
        ]);
      }
    } else if (Array.isArray(bg)) {
      out.push(bg);
    }
    if (Array.isArray(node?.children)) {
      for (const child of node.children) collectBgColors(child, out);
    }
    return out;
  }

  test(
    'happy path: compiles multi-target Xcode fixture (App @main + WidgetBundle @main + namespaced .xcassets) and resolves symbols at runtime',
    async () => {
      const root = makeTempDir('openpeach-e2e-xcassets-happy-');
      const cacheRoot = sharedE2ECacheRoot;

      // Primary iOS App target sources using generated ColorResource, ImageResource, Color, Image, and nested namespaces
      writeFile(
        path.join(root, 'MultiApp/MultiApp.swift'),
        `import SwiftUI
import UIKit

@main
struct MultiApp: App {
    var body: some Scene {
        WindowGroup {
            HomeView()
        }
    }
}
`
      );

      writeFile(
        path.join(root, 'MultiApp/HomeView.swift'),
        `import SwiftUI
import UIKit

struct HomeView: View {
    var body: some View {
        VStack(spacing: 12) {
            Text(SharedBanner.headline)
                .foregroundStyle(Color(.brandAccent))
            Color.brandAccent
                .frame(width: 120, height: 40)
            Color(ColorResource.Theme.surfaceCard)
                .frame(width: 120, height: 40)
            Image(.heroBanner)
                .frame(width: 64, height: 64)
            Image(ImageResource.Icons.starBadge)
                .frame(width: 24, height: 24)
        }
        .background { Color.Theme.surfaceCard }
    }
}
`
      );

      writeFile(
        path.join(root, 'MultiApp/SharedBanner.swift'),
        `struct SharedBanner {
    static let headline = "Multi-Target Ready"
}
`
      );

      // Secondary WidgetBundle target with its own @main (would cause duplicate @main error if not isolated)
      writeFile(
        path.join(root, 'MultiWidgets/MultiWidgetsBundle.swift'),
        `import SwiftUI

@main
struct MultiWidgetsBundle: WidgetBundle {
    var body: Int { 0 }
}
`
      );

      // Assets.xcassets with colorsets, imagesets, and provides-namespace folders
      writeFile(
        path.join(root, 'MultiApp/Assets.xcassets/Contents.json'),
        JSON.stringify({ info: { author: 'xcode', version: 1 } })
      );
      writeFile(
        path.join(root, 'MultiApp/Assets.xcassets/BrandAccent.colorset/Contents.json'),
        JSON.stringify({
          colors: [
            {
              idiom: 'universal',
              color: {
                'color-space': 'srgb',
                components: { red: '0.125', green: '0.450', blue: '0.900', alpha: '1.000' },
              },
            },
          ],
        })
      );
      writeFile(
        path.join(root, 'MultiApp/Assets.xcassets/Theme/Contents.json'),
        JSON.stringify({ properties: { 'provides-namespace': true } })
      );
      writeFile(
        path.join(root, 'MultiApp/Assets.xcassets/Theme/SurfaceCard.colorset/Contents.json'),
        JSON.stringify({
          colors: [
            {
              idiom: 'universal',
              color: {
                'color-space': 'srgb',
                components: { red: '0.950', green: '0.960', blue: '0.980', alpha: '1.000' },
              },
            },
          ],
        })
      );
      writeFile(
        path.join(root, 'MultiApp/Assets.xcassets/HeroBanner.imageset/Contents.json'),
        JSON.stringify({
          images: [{ filename: 'hero@2x.png', idiom: 'universal', scale: '2x' }],
        })
      );
      writeFile(path.join(root, 'MultiApp/Assets.xcassets/HeroBanner.imageset/hero@2x.png'), TINY_PNG_BYTES);

      writeFile(
        path.join(root, 'MultiApp/Assets.xcassets/Icons/Contents.json'),
        JSON.stringify({ properties: { 'provides-namespace': true } })
      );
      writeFile(
        path.join(root, 'MultiApp/Assets.xcassets/Icons/StarBadge.imageset/Contents.json'),
        JSON.stringify({
          images: [{ filename: 'star@3x.png', idiom: 'universal', scale: '3x' }],
        })
      );
      writeFile(path.join(root, 'MultiApp/Assets.xcassets/Icons/StarBadge.imageset/star@3x.png'), TINY_PNG_BYTES);

      // Multi-target project.pbxproj
      writeFile(
        path.join(root, 'MultiApp.xcodeproj/project.pbxproj'),
        `// !$*UTF8*$!
{
  archiveVersion = 1;
  objects = {
    BF01 = {isa = PBXBuildFile; fileRef = FR01; };
    BF02 = {isa = PBXBuildFile; fileRef = FR02; };
    BF03 = {isa = PBXBuildFile; fileRef = FR03; };
    BF04 = {isa = PBXBuildFile; fileRef = FR04; };
    BF05 = {isa = PBXBuildFile; fileRef = FR03; };

    FR01 = {isa = PBXFileReference; path = MultiApp.swift; sourceTree = "<group>"; };
    FR02 = {isa = PBXFileReference; path = HomeView.swift; sourceTree = "<group>"; };
    FR03 = {isa = PBXFileReference; path = SharedBanner.swift; sourceTree = "<group>"; };
    FR04 = {isa = PBXFileReference; path = MultiWidgetsBundle.swift; sourceTree = "<group>"; };

    GR00 = {isa = PBXGroup; children = (GR01, GR02,); sourceTree = "<group>"; };
    GR01 = {isa = PBXGroup; children = (FR01, FR02, FR03,); path = MultiApp; sourceTree = "<group>"; };
    GR02 = {isa = PBXGroup; children = (FR04,); path = MultiWidgets; sourceTree = "<group>"; };

    SP01 = {isa = PBXSourcesBuildPhase; files = (BF01, BF02, BF03,); };
    SP02 = {isa = PBXSourcesBuildPhase; files = (BF04, BF05,); };

    NT01 = {isa = PBXNativeTarget; buildPhases = (SP01,); name = MultiApp; productName = MultiApp; productType = "com.apple.product-type.application"; };
    NT02 = {isa = PBXNativeTarget; buildPhases = (SP02,); name = MultiWidgetsExtension; productName = MultiWidgetsExtension; productType = "com.apple.product-type.app-extension"; };
  };
}
`
      );

      const scan = scanSwiftUIProject(root);
      expect(scan.primaryTargetName).toBe('MultiApp');
      expect(scan.excludedTargetNames).toEqual(['MultiWidgetsExtension']);
      expect(scan.assetColorsets.map((c) => c.name)).toEqual(['BrandAccent', 'Theme/SurfaceCard']);
      expect(scan.assetImagesets.map((i) => i.name)).toEqual(['HeroBanner', 'Icons/StarBadge']);

      const built = buildSwiftWasmProject(root, {
        cacheRoot,
      });

      expect(built.pipeline).toBe('framework');
      expect(fs.existsSync(built.wasmPath)).toBe(true);
      expect(fs.statSync(built.wasmPath).size).toBeGreaterThan(1024);

      const runtime = await createBrowserFrameworkRuntime({
        wasmBytes: fs.readFileSync(built.wasmPath),
        appName: 'MultiApp',
        device: 'iphone-17-pro',
        colorScheme: 'light',
      });
      const snapshot = runtime.getSnapshot();
      expect(snapshot.target).toBe('swiftwasm-framework');
      expect(snapshot.state.layerCount).toBeGreaterThan(0);

      const sceneColors = collectBgColors(snapshot.scene);
      // BrandAccent: (0.125, 0.450, 0.900, 1.0)
      expect(
        sceneColors.some(
          (c) =>
            Math.abs(c[0]! - 0.125) < 0.02 &&
            Math.abs(c[1]! - 0.45) < 0.02 &&
            Math.abs(c[2]! - 0.9) < 0.02
        )
      ).toBe(true);
      // Theme/SurfaceCard: (0.950, 0.960, 0.980, 1.0)
      expect(
        sceneColors.some(
          (c) =>
            Math.abs(c[0]! - 0.95) < 0.02 &&
            Math.abs(c[1]! - 0.96) < 0.02 &&
            Math.abs(c[2]! - 0.98) < 0.02
        )
      ).toBe(true);
    },
    SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
  );

  test(
    'edge path: compiles hyphenated/spaced/keyword .xcassets names and resolves dark/light color traits at runtime',
    async () => {
      const root = makeTempDir('openpeach-e2e-xcassets-edge-');
      const cacheRoot = sharedE2ECacheRoot;

      writeFile(
        path.join(root, 'EdgeApp/EdgeApp.swift'),
        `import SwiftUI
import UIKit

@main
struct EdgeApp: App {
    var body: some Scene {
        WindowGroup {
            EdgeAssetView()
        }
    }
}

struct EdgeAssetView: View {
    var body: some View {
        VStack(spacing: 8) {
            Color(.brandPrimary)
                .frame(width: 200, height: 80)
            Color(._123Badge)
                .frame(width: 40, height: 40)
            Color(.\`default\`)
                .frame(width: 40, height: 40)
            Image(.heroImage2)
                .frame(width: 64, height: 64)
        }
        .background { Color.brandPrimary }
    }
}
`
      );

      // Hyphenated asset with distinct light & dark appearances
      writeFile(
        path.join(root, 'EdgeApp/Assets.xcassets/brand-primary.colorset/Contents.json'),
        JSON.stringify({
          colors: [
            {
              idiom: 'universal',
              color: {
                'color-space': 'srgb',
                components: { red: '0.100', green: '0.200', blue: '0.900', alpha: '1.000' },
              },
            },
            {
              idiom: 'universal',
              appearances: [{ appearance: 'luminosity', value: 'dark' }],
              color: {
                'color-space': 'srgb',
                components: { red: '0.950', green: '0.350', blue: '0.150', alpha: '1.000' },
              },
            },
          ],
        })
      );

      // Digit-prefixed colorset
      writeFile(
        path.join(root, 'EdgeApp/Assets.xcassets/123-badge.colorset/Contents.json'),
        JSON.stringify({
          colors: [
            {
              idiom: 'universal',
              color: {
                'color-space': 'srgb',
                components: { red: '0.2', green: '0.8', blue: '0.3', alpha: '1.0' },
              },
            },
          ],
        })
      );

      // Swift keyword colorset
      writeFile(
        path.join(root, 'EdgeApp/Assets.xcassets/default.colorset/Contents.json'),
        JSON.stringify({
          colors: [
            {
              idiom: 'universal',
              color: {
                'color-space': 'srgb',
                components: { red: '0.5', green: '0.5', blue: '0.5', alpha: '1.0' },
              },
            },
          ],
        })
      );

      // Spaced + numbered imageset
      writeFile(
        path.join(root, 'EdgeApp/Assets.xcassets/Hero Image 2.imageset/Contents.json'),
        JSON.stringify({
          images: [{ filename: 'hero-image-2@2x.png', idiom: 'universal', scale: '2x' }],
        })
      );
      writeFile(
        path.join(root, 'EdgeApp/Assets.xcassets/Hero Image 2.imageset/hero-image-2@2x.png'),
        TINY_PNG_BYTES
      );

      // Missing image file edge case (should not crash scan or codegen)
      writeFile(
        path.join(root, 'EdgeApp/Assets.xcassets/MissingAsset.imageset/Contents.json'),
        JSON.stringify({
          images: [{ filename: 'does-not-exist.png', idiom: 'universal', scale: '2x' }],
        })
      );

      const scan = scanSwiftUIProject(root);
      expect(scan.assetColorsets.map((c) => c.name)).toEqual([
        '123-badge',
        'brand-primary',
        'default',
      ]);
      expect(scan.assetImagesets.map((i) => i.name)).toEqual(['Hero Image 2']);

      const built = buildSwiftWasmProject(root, {
        cacheRoot,
      });
      expect(built.pipeline).toBe('framework');
      expect(fs.existsSync(built.wasmPath)).toBe(true);

      const wasmBytes = fs.readFileSync(built.wasmPath);

      const lightRuntime = await createBrowserFrameworkRuntime({
        wasmBytes,
        appName: 'EdgeApp',
        device: 'iphone-17-pro',
        colorScheme: 'light',
      });
      const lightColors = collectBgColors(lightRuntime.getSnapshot().scene);
      // Light brand-primary: (0.1, 0.2, 0.9, 1.0)
      expect(
        lightColors.some(
          (c) =>
            Math.abs(c[0]! - 0.1) < 0.02 &&
            Math.abs(c[1]! - 0.2) < 0.02 &&
            Math.abs(c[2]! - 0.9) < 0.02
        )
      ).toBe(true);

      const darkRuntime = await createBrowserFrameworkRuntime({
        wasmBytes,
        appName: 'EdgeApp',
        device: 'iphone-17-pro',
        colorScheme: 'dark',
      });
      const darkColors = collectBgColors(darkRuntime.getSnapshot().scene);
      // Dark brand-primary: (0.95, 0.35, 0.15, 1.0)
      expect(
        darkColors.some(
          (c) =>
            Math.abs(c[0]! - 0.95) < 0.02 &&
            Math.abs(c[1]! - 0.35) < 0.02 &&
            Math.abs(c[2]! - 0.15) < 0.02
        )
      ).toBe(true);
    },
    SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
  );
});
