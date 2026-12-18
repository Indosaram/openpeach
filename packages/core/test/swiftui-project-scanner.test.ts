import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OPENPEACH_PIPELINE_ENV,
  resolveOpenPeachPipeline,
  scanSwiftUIProject,
  SwiftProjectNotFoundError,
  type ScannedSwiftUIProject,
} from '../src/swiftui-project-scanner.ts';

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
  test('scans unmodified external-apps/SwiftUI-Landmarks (.xcodeproj)', () => {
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

  test('external-apps/SwiftUI-Landmarks remains completely unmodified in git', () => {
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

  test('selects pipeline by capability and honors OPENPEACH_PIPELINE=legacy|framework override', () => {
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

    const forcedFramework = scanSwiftUIProject(swiftUiDir, {
      env: { [OPENPEACH_PIPELINE_ENV]: 'framework' },
    });
    expect(forcedFramework.pipeline).toBe('framework');
    expect(forcedFramework.pipelineReason).toBe('env:OPENPEACH_PIPELINE=framework');

    const uikitDir = makeTempDir('openpeach-pipeline-uikit-');
    fs.writeFileSync(
      path.join(uikitDir, 'AppDelegate.swift'),
      `import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {}
`
    );
    const forcedLegacy = scanSwiftUIProject(uikitDir, {
      env: { [OPENPEACH_PIPELINE_ENV]: 'legacy' },
    });
    expect(forcedLegacy.pipeline).toBe('legacy');
    expect(forcedLegacy.pipelineReason).toBe('env:OPENPEACH_PIPELINE=legacy');

    expect(
      resolveOpenPeachPipeline({ appFramework: 'uikit', entryKind: 'uikit-app-delegate' }, {})
        .pipeline
    ).toBe('framework');
    expect(
      resolveOpenPeachPipeline({ appFramework: 'swiftui', entryKind: 'swiftui-app' }, {})
        .pipeline
    ).toBe('framework');
  });
});
