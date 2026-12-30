import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveOpenPeachPipeline,
  scanSwiftUIProject,
  SwiftProjectNotFoundError,
  type ScannedSwiftUIProject,
} from '../src/swiftui-project-scanner.ts';
import { parsePbxprojTargets } from '../src/xcode-targets.ts';

const WORKTREE_ROOT = path.resolve(import.meta.dir, '../../..');
const LANDMARKS_DIR = path.join(WORKTREE_ROOT, 'external-apps/SwiftUI-Landmarks');

const EXPECTED_LANDMARKS_SOURCES = [
  'Landmarks/LandmarksApp.swift',
  'Landmarks/Model/Landmark.swift',
  'Landmarks/Model/ModelData.swift',
  'Landmarks/Views/ContentView.swift',
  'Landmarks/Views/Helper/CircleImage.swift',
  'Landmarks/Views/Helper/FavoriteButton.swift',
  'Landmarks/Views/Helper/MapView.swift',
  'Landmarks/Views/Landmarks/LandmarkDetail.swift',
  'Landmarks/Views/Landmarks/LandmarkList.swift',
  'Landmarks/Views/Landmarks/LandmarkRow.swift',
];

const EXPECTED_LANDMARKS_IMAGESETS = [
  'charleyrivers',
  'chilkoottrail',
  'chincoteague',
  'hiddenlake',
  'icybay',
  'lakemcdonald',
  'rainbowlake',
  'silversalmoncreek',
  'stmarylake',
  'turtlerock',
  'twinlake',
  'umbagog',
];

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('scanSwiftUIProject', () => {
  test.skipIf(!fs.existsSync(LANDMARKS_DIR))('scans unmodified external-apps/SwiftUI-Landmarks (.xcodeproj)', () => {
    const manifest: ScannedSwiftUIProject = scanSwiftUIProject(LANDMARKS_DIR);

    expect(manifest.projectType).toBe('xcodeproj');
    expect(manifest.rootDir).toBe(path.resolve(LANDMARKS_DIR));
    expect(manifest.projectFile).toBe(path.join(manifest.rootDir, 'Landmarks.xcodeproj'));
    expect(manifest.appStructName).toBe('LandmarksApp');
    expect(manifest.rootViewName).toBe('ContentView');
    expect(manifest.entryFile).toBe(path.join(manifest.rootDir, 'Landmarks/LandmarksApp.swift'));

    const relSources = manifest.swiftSources
      .map((abs) => path.relative(manifest.rootDir, abs).split(path.sep).join('/'))
      .sort();
    expect(relSources).toEqual(EXPECTED_LANDMARKS_SOURCES);

    // Explicitly verify Tests and UITests are excluded
    for (const src of relSources) {
      expect(src).not.toContain('LandmarksTests');
      expect(src).not.toContain('LandmarksUITests');
    }

    // JSON resources
    const jsonNames = manifest.jsonResources.map((r) => r.name);
    expect(jsonNames).toContain('landmarkData.json');
    const landmarkJson = manifest.jsonResources.find((r) => r.name === 'landmarkData.json');
    expect(landmarkJson).toBeDefined();
    expect(fs.existsSync(landmarkJson!.path)).toBe(true);
    // Ensure xcassets Contents.json files are not reported as app JSON resources
    expect(jsonNames).not.toContain('Contents.json');

    // All 12 Assets.xcassets imagesets with resolved image paths
    expect(manifest.assetImagesets.length).toBe(12);
    const imagesetNames = manifest.assetImagesets.map((a) => a.name).sort();
    expect(imagesetNames).toEqual(EXPECTED_LANDMARKS_IMAGESETS);
    for (const asset of manifest.assetImagesets) {
      expect(fs.existsSync(asset.resolvedPath)).toBe(true);
      expect(asset.resolvedPath).toMatch(/\.(jpg|jpeg|png)$/i);
      expect(asset.imagesetDir.endsWith(`${asset.name}.imageset`)).toBe(true);
    }

    // Deterministic 64-char sha256
    expect(manifest.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
    const second = scanSwiftUIProject(LANDMARKS_DIR);
    expect(second.sourceSha256).toBe(manifest.sourceSha256);
  });

  test('scans a synthetic SwiftPM (Package.swift) SwiftUI fixture', () => {
    const root = makeTempDir('openpeach-swiftpm-fixture-');

    fs.writeFileSync(
      path.join(root, 'Package.swift'),
      `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PeachDemo",
    targets: [
        .executableTarget(name: "PeachDemo"),
        .testTarget(name: "PeachDemoTests", dependencies: ["PeachDemo"]),
    ]
)
`
    );

    const appDir = path.join(root, 'Sources/PeachDemo');
    const viewsDir = path.join(appDir, 'Views');
    const resourcesDir = path.join(appDir, 'Resources');
    const assetsDir = path.join(resourcesDir, 'Assets.xcassets');
    const heroImageset = path.join(assetsDir, 'hero.imageset');
    const testsDir = path.join(root, 'Tests/PeachDemoTests');
    const previewDir = path.join(appDir, 'Preview Content');

    fs.mkdirSync(viewsDir, { recursive: true });
    fs.mkdirSync(heroImageset, { recursive: true });
    fs.mkdirSync(testsDir, { recursive: true });
    fs.mkdirSync(previewDir, { recursive: true });

    fs.writeFileSync(
      path.join(appDir, 'PeachDemoApp.swift'),
      `import SwiftUI

@main
struct PeachDemoApp: App {
    var body: some Scene {
        WindowGroup {
            HomeScreenView()
        }
    }
}
`
    );

    fs.writeFileSync(
      path.join(viewsDir, 'HomeScreenView.swift'),
      `import SwiftUI

struct HomeScreenView: View {
    var body: some View {
        Text("Hello OpenPeach")
    }
}

#Preview {
    HomeScreenView()
}
`
    );

    // Previews-only file should be excluded
    fs.writeFileSync(
      path.join(viewsDir, 'HomeScreenPreviews.swift'),
      `import SwiftUI

#Preview {
    HomeScreenView()
}
`
    );

    // Preview Content file should be excluded
    fs.writeFileSync(
      path.join(previewDir, 'SampleData.swift'),
      `import Foundation
let sample = "preview"
`
    );

    // Test file should be excluded
    fs.writeFileSync(
      path.join(testsDir, 'PeachDemoTests.swift'),
      `import XCTest
final class PeachDemoTests: XCTestCase {}
`
    );

    // JSON resource
    fs.writeFileSync(
      path.join(resourcesDir, 'catalog.json'),
      JSON.stringify([{ id: 1, title: 'Peach' }])
    );

    // Assets.xcassets with @2x and @3x variants (should prefer @3x)
    fs.writeFileSync(
      path.join(assetsDir, 'Contents.json'),
      JSON.stringify({ info: { author: 'xcode', version: 1 } })
    );
    fs.writeFileSync(path.join(heroImageset, 'hero@2x.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(heroImageset, 'hero@3x.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(
      path.join(heroImageset, 'Contents.json'),
      JSON.stringify({
        images: [
          { idiom: 'universal', scale: '1x' },
          { filename: 'hero@2x.png', idiom: 'universal', scale: '2x' },
          { filename: 'hero@3x.png', idiom: 'universal', scale: '3x' },
        ],
        info: { author: 'xcode', version: 1 },
      })
    );

    const manifest = scanSwiftUIProject(root);

    expect(manifest.projectType).toBe('swiftpm');
    expect(manifest.rootDir).toBe(path.resolve(root));
    expect(manifest.projectFile).toBe(path.join(manifest.rootDir, 'Package.swift'));
    expect(manifest.appStructName).toBe('PeachDemoApp');
    expect(manifest.rootViewName).toBe('HomeScreenView');

    const relSources = manifest.swiftSources
      .map((abs) => path.relative(manifest.rootDir, abs).split(path.sep).join('/'))
      .sort();
    expect(relSources).toEqual([
      'Sources/PeachDemo/PeachDemoApp.swift',
      'Sources/PeachDemo/Views/HomeScreenView.swift',
    ]);

    expect(manifest.jsonResources.map((r) => r.name)).toEqual(['catalog.json']);
    expect(manifest.assetImagesets.length).toBe(1);
    expect(manifest.assetImagesets[0]!.name).toBe('hero');
    expect(manifest.assetImagesets[0]!.scale).toBe('3x');
    expect(manifest.assetImagesets[0]!.resolvedPath).toBe(
      path.join(manifest.rootDir, 'Sources/PeachDemo/Resources/Assets.xcassets/hero.imageset/hero@3x.png')
    );

    // Changing a Swift file updates sourceSha256
    const beforeHash = manifest.sourceSha256;
    fs.appendFileSync(path.join(viewsDir, 'HomeScreenView.swift'), '\n// modified\n');
    const updated = scanSwiftUIProject(root);
    expect(updated.sourceSha256).not.toBe(beforeHash);
  });

  test('throws SwiftProjectNotFoundError when directory has no .swift files', () => {
    const emptyDir = makeTempDir('openpeach-no-swift-');
    fs.writeFileSync(path.join(emptyDir, 'README.md'), '# Not a Swift project\n');

    expect(() => scanSwiftUIProject(emptyDir)).toThrow(SwiftProjectNotFoundError);
    expect(() => scanSwiftUIProject(path.join(emptyDir, 'does-not-exist'))).toThrow(
      SwiftProjectNotFoundError
    );
  });

  test.skipIf(!fs.existsSync(LANDMARKS_DIR))('external-apps/SwiftUI-Landmarks remains completely unmodified in git', () => {
    const proc = Bun.spawnSync(['git', 'status', '--short'], {
      cwd: LANDMARKS_DIR,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(proc.exitCode).toBe(0);
    const stdout = new TextDecoder().decode(proc.stdout).trim();
    expect(stdout).toBe('');
  });

  test('detects UIKit @UIApplicationMain, @main UIApplicationDelegate, and UIApplicationMain() entry points', () => {
    // 1. @UIApplicationMain
    const attrDir = makeTempDir('openpeach-uikit-attr-');
    fs.writeFileSync(
      path.join(attrDir, 'AppDelegate.swift'),
      `import UIKit

@UIApplicationMain
class LegacyDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
}
`
    );
    const attrScan = scanSwiftUIProject(attrDir, { env: {} });
    expect(attrScan.appFramework).toBe('uikit');
    expect(attrScan.entryKind).toBe('uikit-app-delegate');
    expect(attrScan.appDelegateName).toBe('LegacyDelegate');
    expect(attrScan.appStructName).toBeNull();
    expect(attrScan.entryFile).toBe(path.join(attrDir, 'AppDelegate.swift'));
    expect(attrScan.pipeline).toBe('framework');

    // 2. @main with UIApplicationDelegate
    const mainDelDir = makeTempDir('openpeach-uikit-main-delegate-');
    fs.writeFileSync(
      path.join(mainDelDir, 'AppDelegate.swift'),
      `import UIKit

@main
final class ModernAppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
}
`
    );
    const mainDelScan = scanSwiftUIProject(mainDelDir, { env: {} });
    expect(mainDelScan.appFramework).toBe('uikit');
    expect(mainDelScan.entryKind).toBe('uikit-app-delegate');
    expect(mainDelScan.appDelegateName).toBe('ModernAppDelegate');
    expect(mainDelScan.pipeline).toBe('framework');

    // 3. Explicit UIApplicationMain(...) in main.swift
    const mainCallDir = makeTempDir('openpeach-uikit-main-call-');
    fs.writeFileSync(
      path.join(mainCallDir, 'main.swift'),
      `import UIKit

UIApplicationMain(
    CommandLine.argc,
    CommandLine.unsafeArgv,
    nil,
    NSStringFromClass(CustomAppDelegate.self)
)
`
    );
    fs.writeFileSync(
      path.join(mainCallDir, 'CustomAppDelegate.swift'),
      `import UIKit

class CustomAppDelegate: UIResponder, UIApplicationDelegate {}
`
    );
    const mainCallScan = scanSwiftUIProject(mainCallDir, { env: {} });
    expect(mainCallScan.appFramework).toBe('uikit');
    expect(mainCallScan.entryKind).toBe('uikit-main');
    expect(mainCallScan.appDelegateName).toBe('CustomAppDelegate');
    expect(mainCallScan.entryFile).toBe(path.join(mainCallDir, 'main.swift'));
    expect(mainCallScan.pipeline).toBe('framework');
  });

  test('selects unified framework pipeline by capability for SwiftUI and UIKit projects', () => {
    const swiftUiDir = makeTempDir('openpeach-pipeline-swiftui-');
    fs.writeFileSync(
      path.join(swiftUiDir, 'DemoApp.swift'),
      `import SwiftUI

@main
struct DemoApp: App {
    var body: some Scene {
        WindowGroup { Text("Hi") }
    }
}
`
    );

    const defaultSwiftUI = scanSwiftUIProject(swiftUiDir, { env: {} });
    expect(defaultSwiftUI.appFramework).toBe('swiftui');
    expect(defaultSwiftUI.entryKind).toBe('swiftui-app');
    expect(defaultSwiftUI.pipeline).toBe('framework');
    expect(defaultSwiftUI.pipelineReason).toBe('default:framework');

    const uikitDir = makeTempDir('openpeach-pipeline-uikit-');
    fs.writeFileSync(
      path.join(uikitDir, 'AppDelegate.swift'),
      `import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {}
`
    );
    const defaultUIKit = scanSwiftUIProject(uikitDir, { env: {} });
    expect(defaultUIKit.pipeline).toBe('framework');
    expect(defaultUIKit.pipelineReason).toBe('capability:uikit-app-delegate');

    expect(
      resolveOpenPeachPipeline({ appFramework: 'uikit', entryKind: 'uikit-app-delegate' }, {})
        .pipeline
    ).toBe('framework');
    expect(
      resolveOpenPeachPipeline({ appFramework: 'swiftui', entryKind: 'swiftui-app' }, {})
        .pipeline
    ).toBe('framework');
  });

  test('preserves exact ScannedSwiftUIProject, bit-for-bit sourceSha256, and parsePbxprojTargets parity across multi-target Xcode projects, nested comments, #Preview, @main, and .xcassets', () => {
    const root = makeTempDir('openpeach-parity-multitarget-');
    const appDir = path.join(root, 'App');
    const widgetDir = path.join(root, 'WidgetExt');
    const assetsDir = path.join(appDir, 'Assets.xcassets');
    const logoDir = path.join(assetsDir, 'Logo.imageset');
    const accentDir = path.join(assetsDir, 'BrandAccent.colorset');
    const projDir = path.join(root, 'MultiTarget.xcodeproj');

    fs.mkdirSync(logoDir, { recursive: true });
    fs.mkdirSync(accentDir, { recursive: true });
    fs.mkdirSync(widgetDir, { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });

    const appSwiftPath = path.join(appDir, 'MultiApp.swift');
    const viewSwiftPath = path.join(appDir, 'RootDashboardView.swift');
    const previewOnlyPath = path.join(appDir, 'PreviewOnly.swift');
    const providerOnlyPath = path.join(appDir, 'ProviderOnly.swift');
    const widgetSwiftPath = path.join(widgetDir, 'WidgetExtBundle.swift');
    const configJsonPath = path.join(appDir, 'config.json');
    const logoPngPath = path.join(logoDir, 'logo@3x.png');
    const accentJsonPath = path.join(accentDir, 'Contents.json');
    const pbxprojPath = path.join(projDir, 'project.pbxproj');

    fs.writeFileSync(
      appSwiftPath,
      `// @main struct CommentedOutApp: App {}
/* outer comment
   /* nested comment
      @main struct NestedCommentApp: App {}
   */
   still inside outer comment
*/
import SwiftUI

@main
struct MultiApp: App {
    let fakeCommentInString = "https://example.com // not a comment /* or block */ \\"quoted\\""
    var body: some Scene {
        WindowGroup {
            RootDashboardView()
        }
    }
}
`
    );

    fs.writeFileSync(
      viewSwiftPath,
      `import SwiftUI

struct RootDashboardView: View {
    var body: some View {
        Text("Dashboard")
    }
}

#Preview("Light") {
    RootDashboardView()
}
`
    );

    // Must be excluded as preview-only (with nested comments around #Preview)
    fs.writeFileSync(
      previewOnlyPath,
      `/* header /* nested */ */
import SwiftUI
// Preview macro only
#Preview {
    RootDashboardView()
}
`
    );

    fs.writeFileSync(
      providerOnlyPath,
      `import SwiftUI
struct Dashboard_Previews: PreviewProvider {
    static var previews: some View { RootDashboardView() }
}
`
    );

    fs.writeFileSync(
      widgetSwiftPath,
      `import WidgetKit
import SwiftUI

@main
struct WidgetExtBundle: WidgetBundle {
    var body: some Widget { EmptyWidget() }
}
`
    );

    fs.writeFileSync(configJsonPath, JSON.stringify({ theme: 'peach' }));
    fs.writeFileSync(
      path.join(assetsDir, 'Contents.json'),
      JSON.stringify({ info: { author: 'xcode', version: 1 } })
    );
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    fs.writeFileSync(logoPngPath, pngBytes);
    fs.writeFileSync(
      path.join(logoDir, 'Contents.json'),
      JSON.stringify({
        images: [{ filename: 'logo@3x.png', idiom: 'universal', scale: '3x' }],
        info: { author: 'xcode', version: 1 },
      })
    );
    fs.writeFileSync(
      accentJsonPath,
      JSON.stringify({
        colors: [{ idiom: 'universal', color: { 'color-space': 'srgb', components: { red: '1.0', green: '0.5', blue: '0.2', alpha: '1.0' } } }],
        info: { author: 'xcode', version: 1 },
      })
    );

    const pbxContent = `// !$*UTF8*$!
{
\tarchiveVersion = 1;
\tclasses = {
\t};
\tobjectVersion = 56;
\tobjects = {
\t\tBF0000000000000000000001 /* MultiApp.swift in Sources */ = {isa = PBXBuildFile; fileRef = FR0000000000000000000001; };
\t\tBF0000000000000000000002 /* RootDashboardView.swift in Sources */ = {isa = PBXBuildFile; fileRef = FR0000000000000000000002; };
\t\tBF0000000000000000000003 /* WidgetExtBundle.swift in Sources */ = {isa = PBXBuildFile; fileRef = FR0000000000000000000003; };
\t\tFR0000000000000000000001 = {isa = PBXFileReference; path = MultiApp.swift; sourceTree = "<group>"; };
\t\tFR0000000000000000000002 = {isa = PBXFileReference; path = RootDashboardView.swift; sourceTree = "<group>"; };
\t\tFR0000000000000000000003 = {isa = PBXFileReference; path = WidgetExtBundle.swift; sourceTree = "<group>"; };
\t\tGR0000000000000000000001 = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (GR0000000000000000000002, GR0000000000000000000003);
\t\t\tsourceTree = "<group>";
\t\t};
\t\tGR0000000000000000000002 = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (FR0000000000000000000001, FR0000000000000000000002);
\t\t\tpath = App;
\t\t\tsourceTree = "<group>";
\t\t};
\t\tGR0000000000000000000003 = {
\t\t\tisa = PBXGroup;
\t\t\tchildren = (FR0000000000000000000003);
\t\t\tpath = WidgetExt;
\t\t\tsourceTree = "<group>";
\t\t};
\t\tTT0000000000000000000001 = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = CL0000000000000000000001;
\t\t\tbuildPhases = (SP0000000000000000000001);
\t\t\tname = MultiApp;
\t\t\tproductName = MultiApp;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
\t\tTT0000000000000000000002 = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = CL0000000000000000000002;
\t\t\tbuildPhases = (SP0000000000000000000002);
\t\t\tname = WidgetExt;
\t\t\tproductName = WidgetExt;
\t\t\tproductType = "com.apple.product-type.app-extension";
\t\t};
\t\tPP0000000000000000000001 = {
\t\t\tisa = PBXProject;
\t\t\tbuildConfigurationList = CL0000000000000000000003;
\t\t\ttargets = (TT0000000000000000000001, TT0000000000000000000002);
\t\t};
\t\tSP0000000000000000000001 = {
\t\t\tisa = PBXSourcesBuildPhase;
\t\t\tfiles = (BF0000000000000000000001, BF0000000000000000000002);
\t\t};
\t\tSP0000000000000000000002 = {
\t\t\tisa = PBXSourcesBuildPhase;
\t\t\tfiles = (BF0000000000000000000003);
\t\t};
\t\tBC0000000000000000000001 = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tSDKROOT = iphoneos;
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tBC0000000000000000000002 = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tSDKROOT = iphoneos;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tBC0000000000000000000003 = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tSDKROOT = iphoneos;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tCL0000000000000000000001 = { isa = XCConfigurationList; buildConfigurations = (BC0000000000000000000001); };
\t\tCL0000000000000000000002 = { isa = XCConfigurationList; buildConfigurations = (BC0000000000000000000002); };
\t\tCL0000000000000000000003 = { isa = XCConfigurationList; buildConfigurations = (BC0000000000000000000003); };
\t};
\trootObject = PP0000000000000000000001;
}
`;
    fs.writeFileSync(pbxprojPath, pbxContent);

    // 1. Verify parsePbxprojTargets exact parity
    const parsedTargets = parsePbxprojTargets(pbxContent, root);
    expect(parsedTargets.primaryAppTarget?.name).toBe('MultiApp');
    expect(parsedTargets.primaryAppTarget?.kind).toBe('ios-app');
    expect(parsedTargets.primaryAppTarget?.buildSettings.SWIFT_VERSION).toEqual(['5.0']);
    expect(parsedTargets.excludedTargets.map((t) => t.name)).toEqual(['WidgetExt']);
    expect(parsedTargets.primarySourcePaths.has(path.resolve(appSwiftPath))).toBe(true);
    expect(parsedTargets.primarySourcePaths.has(path.resolve(viewSwiftPath))).toBe(true);
    expect(parsedTargets.excludedSourcePaths.has(path.resolve(widgetSwiftPath))).toBe(true);

    // 2. Verify cold + warm scan parity and bit-for-bit canonical sourceSha256
    const cold = scanSwiftUIProject(root, { env: {} });
    const warm = scanSwiftUIProject(root, { env: {} });
    expect(warm).toEqual(cold);

    expect(cold.appStructName).toBe('MultiApp');
    expect(cold.rootViewName).toBe('RootDashboardView');
    expect(cold.entryFile).toBe(path.resolve(appSwiftPath));
    expect(cold.primaryTargetName).toBe('MultiApp');
    expect(cold.excludedTargetNames).toEqual(['WidgetExt']);
    expect(cold.swiftSources.map((s) => path.basename(s))).toEqual([
      'MultiApp.swift',
      'RootDashboardView.swift',
    ]);
    expect(cold.excludedTargetSources.map((s) => path.basename(s))).toEqual(['WidgetExtBundle.swift']);

    // Compute canonical SHA-256 independently from raw bytes
    const expectedHash = createHash('sha256');
    expectedHash.update('projectType:xcodeproj\n');
    expectedHash.update('projectFile:MultiTarget.xcodeproj\n');
    expectedHash.update('pbxproj:MultiTarget.xcodeproj/project.pbxproj\n');
    expectedHash.update(fs.readFileSync(pbxprojPath));
    expectedHash.update('\n');
    for (const rel of ['App/MultiApp.swift', 'App/RootDashboardView.swift']) {
      expectedHash.update(`swift:${rel}\n`);
      expectedHash.update(fs.readFileSync(path.join(root, rel)));
      expectedHash.update('\n');
    }
    expectedHash.update('json:App/config.json\n');
    expectedHash.update(fs.readFileSync(configJsonPath));
    expectedHash.update('\n');
    expectedHash.update('asset:Logo:App/Assets.xcassets/Logo.imageset/logo@3x.png\n');
    expectedHash.update(fs.readFileSync(logoPngPath));
    expectedHash.update('\n');
    expectedHash.update('colorset:BrandAccent:App/Assets.xcassets/BrandAccent.colorset/Contents.json\n');
    expectedHash.update(fs.readFileSync(accentJsonPath));
    expectedHash.update('\n');
    expect(cold.sourceSha256).toBe(expectedHash.digest('hex'));
  });

  test('invalidates cached binary .xcassets SHA-256 digest when an asset file is modified', () => {
    const root = makeTempDir('openpeach-asset-cache-invalidation-');
    const assetsDir = path.join(root, 'Assets.xcassets');
    const iconDir = path.join(assetsDir, 'AppIconHero.imageset');
    fs.mkdirSync(iconDir, { recursive: true });

    fs.writeFileSync(
      path.join(root, 'App.swift'),
      `import SwiftUI\n@main struct CacheTestApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n`
    );
    fs.writeFileSync(
      path.join(assetsDir, 'Contents.json'),
      JSON.stringify({ info: { author: 'xcode', version: 1 } })
    );
    const pngPath = path.join(iconDir, 'hero@3x.png');
    const originalBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]);
    fs.writeFileSync(pngPath, originalBytes);
    fs.writeFileSync(
      path.join(iconDir, 'Contents.json'),
      JSON.stringify({
        images: [{ filename: 'hero@3x.png', idiom: 'universal', scale: '3x' }],
        info: { author: 'xcode', version: 1 },
      })
    );

    const first = scanSwiftUIProject(root, { env: {} });
    const secondWarm = scanSwiftUIProject(root, { env: {} });
    expect(secondWarm.sourceSha256).toBe(first.sourceSha256);

    // 1. Modify binary asset with different size
    const modifiedLarger = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x09, 0x08, 0x07, 0x06, 0x05, 0x04]);
    fs.writeFileSync(pngPath, modifiedLarger);
    const afterLarger = scanSwiftUIProject(root, { env: {} });
    expect(afterLarger.sourceSha256).not.toBe(first.sourceSha256);

    // 2. Modify binary asset in-place with identical size and explicit new mtime
    const modifiedSameSize = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
    fs.writeFileSync(pngPath, modifiedSameSize);
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(pngPath, future, future);
    const afterSameSize = scanSwiftUIProject(root, { env: {} });
    expect(afterSameSize.sourceSha256).not.toBe(afterLarger.sourceSha256);
    expect(afterSameSize.sourceSha256).not.toBe(first.sourceSha256);

    // 3. Reverting to original bytes restores the exact original sourceSha256
    fs.writeFileSync(pngPath, originalBytes);
    const afterRevert = scanSwiftUIProject(root, { env: {} });
    expect(afterRevert.sourceSha256).toBe(first.sourceSha256);
  });

  test('scans bad condition (801 .swift files + 200 .xcassets PNGs + >600 KB project.pbxproj) accurately across cold and warm scans', () => {
    const root = makeTempDir('openpeach-bad-condition-');
    const appDir = path.join(root, 'App');
    const assetsDir = path.join(appDir, 'Assets.xcassets');
    const projDir = path.join(root, 'LargeApp.xcodeproj');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });

    fs.writeFileSync(
      path.join(appDir, 'LargeApp.swift'),
      `// App entry\n/* /* nested */ */\nimport SwiftUI\n@main struct LargeApp: App {\n  var body: some Scene { WindowGroup { Screen0001View() } }\n}\n`
    );

    const swiftNames = ['LargeApp.swift'];
    for (let i = 1; i < 801; i += 1) {
      const name = `Screen${String(i).padStart(4, '0')}View.swift`;
      swiftNames.push(name);
      fs.writeFileSync(
        path.join(appDir, name),
        `// Screen ${i}\nimport SwiftUI\nstruct Screen${String(i).padStart(4, '0')}View: View {\n  var body: some View { Text("${i}") }\n}\n#Preview { Screen${String(i).padStart(4, '0')}View() }\n`
      );
    }

    fs.writeFileSync(
      path.join(assetsDir, 'Contents.json'),
      JSON.stringify({ info: { author: 'xcode', version: 1 } })
    );
    const pngTemplate = Buffer.alloc(4096);
    pngTemplate[0] = 0x89;
    pngTemplate[1] = 0x50;
    pngTemplate[2] = 0x4e;
    pngTemplate[3] = 0x47;
    for (let i = 0; i < 200; i += 1) {
      const setDir = path.join(assetsDir, `asset_${String(i).padStart(3, '0')}.imageset`);
      fs.mkdirSync(setDir, { recursive: true });
      pngTemplate.writeUInt32BE(i + 1, 8);
      const filename = `asset_${i}@3x.png`;
      fs.writeFileSync(path.join(setDir, filename), pngTemplate);
      fs.writeFileSync(
        path.join(setDir, 'Contents.json'),
        JSON.stringify({
          images: [{ filename, idiom: 'universal', scale: '3x' }],
          info: { author: 'xcode', version: 1 },
        })
      );
    }

    const hexId = (prefix: string, idx: number) =>
      (prefix + idx.toString(16).padStart(20, '0')).slice(0, 24).toUpperCase();
    const buildFiles: string[] = [];
    const fileRefs: string[] = [];
    const phaseFiles: string[] = [];
    const groupChildren: string[] = [];
    for (let i = 0; i < swiftNames.length; i += 1) {
      const bf = hexId('BF01', i);
      const fr = hexId('FR01', i);
      const name = swiftNames[i]!;
      buildFiles.push(`\t\t${bf} /* ${name} in Sources */ = {isa = PBXBuildFile; fileRef = ${fr}; };`);
      fileRefs.push(`\t\t${fr} /* ${name} */ = {isa = PBXFileReference; path = ${name}; sourceTree = "<group>"; };`);
      phaseFiles.push(`\t\t\t\t${bf},`);
      groupChildren.push(`\t\t\t\t${fr},`);
    }
    let pad = 0;
    let approxBytes = buildFiles.join('\n').length + fileRefs.join('\n').length + phaseFiles.join('\n').length + groupChildren.join('\n').length;
    while (approxBytes < 610 * 1024) {
      const bf = hexId('BF99', pad);
      const fr = hexId('FR99', pad);
      const l1 = `\t\t${bf} /* Res${pad}.png in Resources */ = {isa = PBXBuildFile; fileRef = ${fr}; };`;
      const l2 = `\t\t${fr} /* Res${pad}.png */ = {isa = PBXFileReference; path = Res${pad}.png; sourceTree = "<group>"; };`;
      buildFiles.push(l1);
      fileRefs.push(l2);
      approxBytes += l1.length + l2.length + 2;
      pad += 1;
    }

    const pbx = `// !$*UTF8*$!
{
\tarchiveVersion = 1;
\tobjectVersion = 56;
\tobjects = {
${buildFiles.join('\n')}
${fileRefs.join('\n')}
\t\tGR0000000000000000000001 = { isa = PBXGroup; children = (\n${groupChildren.join('\n')}\n\t\t); path = App; sourceTree = "<group>"; };
\t\tTT0000000000000000000001 = { isa = PBXNativeTarget; buildConfigurationList = CL0000000000000000000001; buildPhases = (SP0000000000000000000001); name = LargeApp; productName = LargeApp; productType = "com.apple.product-type.application"; };
\t\tSP0000000000000000000001 = { isa = PBXSourcesBuildPhase; files = (\n${phaseFiles.join('\n')}\n\t\t); };
\t\tCL0000000000000000000001 = { isa = XCConfigurationList; buildConfigurations = (BC0000000000000000000001); };
\t\tBC0000000000000000000001 = { isa = XCBuildConfiguration; buildSettings = { SDKROOT = iphoneos; SWIFT_VERSION = 6.0; }; name = Debug; };
\t};
}
`;
    expect(Buffer.byteLength(pbx)).toBeGreaterThan(600 * 1024);
    fs.writeFileSync(path.join(projDir, 'project.pbxproj'), pbx);

    const cold = scanSwiftUIProject(root, { env: {} });
    const warm = scanSwiftUIProject(root, { env: {} });

    expect(cold.swiftSources.length).toBe(801);
    expect(cold.assetImagesets.length).toBe(200);
    expect(cold.primaryTargetName).toBe('LargeApp');
    expect(cold.appStructName).toBe('LargeApp');
    expect(cold.rootViewName).toBe('Screen0001View');
    expect(cold.swiftVersion).toBe('6.0');
    expect(warm).toEqual(cold);

    // Mutate one of the 200 PNGs and confirm invalidation
    const targetPng = path.join(assetsDir, 'asset_199.imageset', 'asset_199@3x.png');
    fs.appendFileSync(targetPng, Buffer.from([1, 2, 3, 4]));
    const afterAssetEdit = scanSwiftUIProject(root, { env: {} });
    expect(afterAssetEdit.sourceSha256).not.toBe(cold.sourceSha256);
  });
});
