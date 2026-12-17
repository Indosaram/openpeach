import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  formatCompatibilityReportJson,
  scanAppCompatibility,
} from '../src/compat-scanner.ts';
import { discoverAutolinkedNativePackages } from '../../react-native/src/project-resolver.ts';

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

describe('Phase 4/5 Compatibility Scanner & Autolinked Native Package Discovery', () => {
  test('classifies RN/Expo autolinked native packages as sdk-native, compiled-native, and missing', () => {
    const appDir = makeTempDir('openpeach-compat-rn-');

    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify(
        {
          name: 'demo-expo-app',
          dependencies: {
            expo: '^52.0.0',
            'react-native': '0.89.1',
            'expo-font': '^13.0.0',
            'expo-haptics': '^14.0.0',
            'react-native-safe-area-context': '^5.0.0',
            'react-native-screens': '^4.0.0',
            'react-native-uninstalled-camera': '^1.0.0',
          },
        },
        null,
        2,
      ),
    );

    // Install expo-font (Expo module config -> sdk-native)
    const expoFontDir = path.join(appDir, 'node_modules/expo-font');
    fs.mkdirSync(path.join(expoFontDir, 'ios'), { recursive: true });
    fs.writeFileSync(
      path.join(expoFontDir, 'expo-module.config.json'),
      JSON.stringify({ platforms: ['apple'], apple: { modules: ['FontLoaderModule'] } }),
    );
    fs.writeFileSync(path.join(expoFontDir, 'ios/FontLoaderModule.swift'), 'import ExpoModulesCore\n');

    // Install react-native-safe-area-context (.podspec + ObjC++ -> compiled-native)
    const safeAreaDir = path.join(appDir, 'node_modules/react-native-safe-area-context');
    fs.mkdirSync(path.join(safeAreaDir, 'ios'), { recursive: true });
    fs.writeFileSync(
      path.join(safeAreaDir, 'react-native-safe-area-context.podspec'),
      `Pod::Spec.new do |s|
  s.name = "react-native-safe-area-context"
  s.version = "5.0.0"
  s.source_files = "ios/**/*.{h,m,mm}"
end\n`,
    );
    fs.writeFileSync(path.join(safeAreaDir, 'ios/RNCSafeAreaView.mm'), '#import <UIKit/UIKit.h>\n');

    // Install react-native-screens (.podspec + ObjC++ -> compiled-native)
    const screensDir = path.join(appDir, 'node_modules/react-native-screens');
    fs.mkdirSync(path.join(screensDir, 'ios'), { recursive: true });
    fs.writeFileSync(
      path.join(screensDir, 'RNScreens.podspec'),
      `Pod::Spec.new do |s|
  s.name = "RNScreens"
  s.version = "4.0.0"
  s.source_files = "ios/**/*.{h,m,mm}"
end\n`,
    );
    fs.writeFileSync(path.join(screensDir, 'ios/RNSScreen.mm'), '#import <UIKit/UIKit.h>\n');

    // Verify discoverAutolinkedNativePackages directly
    const discovery = discoverAutolinkedNativePackages(appDir, { env: {} });
    expect(discovery.frameworkReady).toBe(false);
    expect(discovery.recommendedPipeline).toBe('legacy');
    expect(discovery.blockingPackages).toEqual(['react-native-uninstalled-camera']);
    expect(discovery.packages.find((p) => p.name === 'expo-font')?.readiness).toBe('sdk-native');
    expect(discovery.packages.find((p) => p.name === 'expo-haptics')?.readiness).toBe('sdk-native');
    expect(discovery.packages.find((p) => p.name === 'react-native-safe-area-context')?.readiness).toBe('compiled-native');
    expect(discovery.packages.find((p) => p.name === 'react-native-screens')?.readiness).toBe('compiled-native');

    // Verify OPENPEACH_PIPELINE=framework override
    const forced = discoverAutolinkedNativePackages(appDir, {
      env: { OPENPEACH_PIPELINE: 'framework' },
    });
    expect(forced.recommendedPipeline).toBe('framework');
    expect(forced.pipelineReason).toBe('env:OPENPEACH_PIPELINE=framework');

    // Verify scanAppCompatibility structured JSON report
    const report = scanAppCompatibility(appDir, { generatedAt: '2026-12-17T00:00:00.000Z' });
    expect(report.schemaVersion).toBe(1);
    expect(report.appName).toBe('demo-expo-app');
    expect(report.platform).toBe('expo');
    expect(report.frameworkPipelineReady).toBe(false);

    const byName = new Map(report.nativePackages.map((p) => [p.name, p]));
    expect(byName.get('react-native')?.status).toBe('sdk-native');
    expect(byName.get('expo-font')?.status).toBe('sdk-native');
    expect(byName.get('expo-haptics')?.status).toBe('sdk-native');
    expect(byName.get('react-native-safe-area-context')?.status).toBe('compiled-native');
    expect(byName.get('react-native-safe-area-context')?.sourceLanguages).toEqual(['objcxx']);
    expect(byName.get('react-native-screens')?.status).toBe('compiled-native');
    expect(byName.get('react-native-uninstalled-camera')?.status).toBe('missing');

    expect(report.summary.sdkNative).toBe(3);
    expect(report.summary.compiledNative).toBe(2);
    expect(report.summary.missing).toBe(1);
    expect(report.summary.missingPackages).toEqual(['react-native-uninstalled-camera']);

    const json = formatCompatibilityReportJson(report);
    const reparsed = JSON.parse(json) as typeof report;
    expect(reparsed).toEqual(report);
  });

  test('scans SwiftUI app directory, classifies OpenPeachSDK frameworks, local SwiftPM targets, and missing Apple frameworks', () => {
    const appDir = makeTempDir('openpeach-compat-swiftui-');
    fs.mkdirSync(path.join(appDir, 'Sources/App'), { recursive: true });
    fs.mkdirSync(path.join(appDir, 'Sources/SharedKit'), { recursive: true });

    fs.writeFileSync(
      path.join(appDir, 'Package.swift'),
      `// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "SampleSwiftApp",
    targets: [
        .target(name: "SharedKit"),
        .executableTarget(name: "App", dependencies: ["SharedKit"]),
    ]
)
`,
    );

    fs.writeFileSync(
      path.join(appDir, 'Sources/SharedKit/Model.swift'),
      `import Foundation
import SwiftData
public struct Item {}
`,
    );

    fs.writeFileSync(
      path.join(appDir, 'Sources/App/ContentView.swift'),
      `import SwiftUI
import Charts
import SharedKit
import WidgetKit
import StoreKit

struct ContentView: View { var body: some View { Text("Hi") } }
`,
    );

    const report = scanAppCompatibility(appDir, { generatedAt: '2026-12-17T00:00:00.000Z' });
    expect(report.platform).toBe('swiftui');
    expect(report.frameworkPipelineReady).toBe(false);

    const fw = new Map(report.appleFrameworks.map((f) => [f.name, f]));
    expect(fw.get('SwiftUI')?.status).toBe('sdk-native');
    expect(fw.get('Foundation')?.status).toBe('sdk-native');
    expect(fw.get('SwiftData')?.status).toBe('sdk-native');
    expect(fw.get('Charts')?.status).toBe('sdk-native');
    expect(fw.get('SharedKit')?.status).toBe('compiled-native');
    expect(fw.get('WidgetKit')?.status).toBe('missing');
    expect(fw.get('StoreKit')?.status).toBe('missing');

    expect(report.summary.missingFrameworks).toEqual(['StoreKit', 'WidgetKit']);
    expect(report.summary.compiledNative).toBe(1);
    expect(report.summary.sdkNative).toBe(4);
  });

  test('reports frameworkPipelineReady = true when all dependencies are sdk-native or compiled-native', () => {
    const appDir = makeTempDir('openpeach-compat-ready-');
    fs.mkdirSync(path.join(appDir, 'Sources'), { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'Sources/Main.swift'),
      `import UIKit
import QuartzCore
import CoreGraphics
`,
    );

    const report = scanAppCompatibility(appDir);
    expect(report.platform).toBe('uikit');
    expect(report.frameworkPipelineReady).toBe(true);
    expect(report.summary.missing).toBe(0);
    expect(report.summary.sdkNative).toBe(3);
  });
});
