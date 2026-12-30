import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanSwiftUIProject } from '../src/swiftui-project-scanner.ts';
import { generateFrameworkPackageSwift } from '../src/swiftwasm-builder.ts';
import { generateAssetSymbolsSwift } from '../src/xcassets-codegen.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-listed-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const CONTENTS = '{"images":[{"filename":"star.svg","idiom":"universal"}],"info":{"author":"xcode","version":1}}';
const MAKE_ICONS = `mkdir -p ../made/Icons.xcassets/star.imageset && cd ../made/Icons.xcassets/star.imageset && echo '${CONTENTS}' > Contents.json && echo '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"/>' > star.svg && echo run >> ../../runs`;

function project(name: string, spec: object): string {
  const dir = path.join(root, name, 'ios');
  fs.mkdirSync(path.join(dir, 'App'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'App/App.swift'),
    'import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { Image("star") } } }\n'
  );
  fs.writeFileSync(path.join(dir, 'project.yml'), JSON.stringify(spec));
  return dir;
}

const target = (more: object = {}) => ({
  App: { type: 'application', platform: 'iOS', sources: ['App', { path: '../made/Icons.xcassets' }], ...more },
});

describe('what an XcodeGen target lists', () => {
  test('is read when it lies outside the project folder', () => {
    const dir = project('outside', {
      targets: {
        App: {
          type: 'application',
          platform: 'iOS',
          sources: ['App', '../made/Icons.xcassets', { path: '../web/page.html', buildPhase: 'resources' }],
        },
      },
    });
    const star = path.join(root, 'outside/made/Icons.xcassets/star.imageset');
    fs.mkdirSync(star, { recursive: true });
    fs.writeFileSync(path.join(star, 'Contents.json'), CONTENTS);
    fs.writeFileSync(path.join(star, 'star.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"/>');
    fs.mkdirSync(path.join(root, 'outside/web'));
    fs.writeFileSync(path.join(root, 'outside/web/page.html'), '<p>page</p>');
    const scan = scanSwiftUIProject(dir);
    expect(scan.assetImagesets.map((image) => image.name)).toEqual(['star']);
    expect(scan.jsonResources.map((resource) => resource.name)).toEqual(['page.html']);
    expect(scan.packageDiagnostics).toEqual([]);
  });

  test.each([
    ['preGenCommand', { options: { preGenCommand: MAKE_ICONS }, targets: target() }],
    ['preBuildScripts', { targets: target({ preBuildScripts: [{ script: `cd "$SRCROOT" && ${MAKE_ICONS}` }] }) }],
  ])('is made by the command in %s, once', (name, spec) => {
    const dir = project(name, spec);
    expect(scanSwiftUIProject(dir).assetImagesets.map((image) => image.name)).toEqual(['star']);
    expect(scanSwiftUIProject(dir).packageDiagnostics).toEqual([]);
    expect(fs.readFileSync(path.join(root, name, 'made/runs'), 'utf8')).toBe('run\n');
  });

  test.each([
    ['silent', { targets: target() }, 'project.yml declares no command'],
    ['failing', { options: { preGenCommand: 'echo no compiler >&2; exit 3' }, targets: target() }, 'no compiler'],
    ['useless', { options: { preGenCommand: 'true' }, targets: target() }, "didn't make it"],
  ])('is named in a warning when it is missing: %s', (name, spec, why) => {
    const [warning, ...others] = scanSwiftUIProject(project(name, spec)).packageDiagnostics;
    expect(others).toEqual([]);
    expect(warning).toMatchObject({ code: 'MISSING_PROJECT_FILE', severity: 'warning' });
    expect(warning!.message).toContain('../made/Icons.xcassets');
    expect(warning!.message).toContain(why);
  });

  test('may be missing when the project says so', () => {
    const sources = ['App', { path: '../made/Icons.xcassets', optional: true }];
    const dir = project('optional', { targets: { App: { type: 'application', platform: 'iOS', sources } } });
    expect(scanSwiftUIProject(dir).packageDiagnostics).toEqual([]);
  });
});

describe('the Debug configuration Xcode runs an app in', () => {
  const conditions = (name: string, spec: object) => {
    const { compilationConditions } = scanSwiftUIProject(
      project(name, { ...spec, targets: { App: { type: 'application', platform: 'iOS', sources: ['App'] } } })
    );
    return generateFrameworkPackageSwift('/sdk', 'v6', undefined, [], undefined, false, undefined, compilationConditions).match(
      /(?<=\.define\(")\w+/g
    );
  };

  test('compiles #if DEBUG code of an XcodeGen project, with what the project adds', () => {
    expect(conditions('debug', {})).toEqual(['DEBUG']);
    const settings = { SWIFT_ACTIVE_COMPILATION_CONDITIONS: '$(inherited) STAGING' };
    expect(conditions('added', { settings })).toEqual(['DEBUG', 'STAGING']);
  });

  test('has none when the project turns the presets off or replaces them', () => {
    expect(conditions('bare', { options: { settingPresets: 'none' } })).toBeNull();
    expect(conditions('replaced', { settings: { SWIFT_ACTIVE_COMPILATION_CONDITIONS: 'QA' } })).toEqual(['QA']);
  });
});

test('a target that turns asset symbols off keeps only the colours registered by name', () => {
  const dir = project('symbols', {
    settings: { ASSETCATALOG_COMPILER_GENERATE_ASSET_SYMBOLS: 'NO' },
    targets: { App: { type: 'application', platform: 'iOS', sources: ['App'] } },
  });
  const color = path.join(dir, 'App/Assets.xcassets/Accent.colorset');
  fs.mkdirSync(color, { recursive: true });
  fs.writeFileSync(
    path.join(color, 'Contents.json'),
    '{"colors":[{"idiom":"universal","color":{"color-space":"srgb","components":{"red":"1","green":"0","blue":"0","alpha":"1"}}}]}'
  );
  const scan = scanSwiftUIProject(dir);
  expect(scan.declaresAssetSymbols).toBe(false);
  const source = generateAssetSymbolsSwift(scan, { declaresSymbols: scan.declaresAssetSymbols });
  expect(source).toContain('_openPeachRegisterNamedColor("Accent"');
  expect(source).not.toContain('extension ColorResource');
});

test('the app gets the Info.plist its target describes, with build settings filled in', () => {
  const dir = project('info', {
    settings: { base: { MARKETING_VERSION: '${APP_VERSION}', CURRENT_PROJECT_VERSION: 7, GENERATE_INFOPLIST_FILE: 'YES', INFOPLIST_KEY_CFBundleDisplayName: 'Tea & Co' } },
    targets: {
      App: { type: 'application', platform: 'iOS', sources: ['App'], info: { path: 'Info.plist', properties: { Group: '$(TeamPrefix)$(TARGET_NAME)', Modes: ['fetch'] } } },
    },
  });
  const plist = scanSwiftUIProject(dir, { env: { APP_VERSION: '2.5.0' } }).infoPlist ?? '';
  const read = (key: string) => new RegExp(`<key>${key}</key>(.*?)(?=<key>|</dict>)`).exec(plist)?.[1];
  expect(read('CFBundleShortVersionString')).toBe('<string>2.5.0</string>');
  expect(read('CFBundleVersion')).toBe('<string>7</string>');
  expect(read('CFBundleDisplayName')).toBe('<string>Tea &amp; Co</string>');
  expect(read('CFBundleName')).toBe('<string>App</string>');
  expect(read('Group')).toBe('<string>App</string>');
  expect(read('Modes')).toBe('<array><string>fetch</string></array>');
});

test('a target that has its own Info.plist keeps what is in it', () => {
  const dir = project('ownInfo', {
    targets: { App: { type: 'application', platform: 'iOS', sources: ['App'], settings: { INFOPLIST_FILE: 'App/Info.plist', PRODUCT_BUNDLE_IDENTIFIER: 'org.example.app' } } },
  });
  fs.writeFileSync(
    path.join(dir, 'App/Info.plist'),
    '<?xml version="1.0"?>\n<plist version="1.0">\n<dict><key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string><key>Address</key><string>https://example.org</string></dict>\n</plist>\n'
  );
  const { infoPlist } = scanSwiftUIProject(dir);
  expect(infoPlist).toContain('<key>CFBundleIdentifier</key><string>org.example.app</string>');
  expect(infoPlist).toContain('<key>Address</key><string>https://example.org</string>');
});
