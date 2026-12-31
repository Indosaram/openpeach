import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scanSwiftUIProject,
  SwiftProjectNotFoundError,
} from '../src/swiftui-project-scanner.ts';
import {
  buildSwiftWasmProject,
  prepareEphemeralSwiftWasmPackage,
  SwiftWasmBuildError,
} from '../src/swiftwasm-builder.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function makeWorkspaceFixture(baseDir: string): {
  workspacePath: string;
  projPath: string;
} {
  const projPath = path.join(baseDir, 'DemoApp.xcodeproj');
  const workspacePath = path.join(baseDir, 'DemoSuite.xcworkspace');

  writeFile(
    path.join(baseDir, 'Config', 'Debug.xcconfig'),
    `SWIFT_ACTIVE_COMPILATION_CONDITIONS = DEBUG STAGING_FLAG\nPRODUCT_BUNDLE_IDENTIFIER = com.openpeach.demo.debug\n`
  );
  writeFile(
    path.join(baseDir, 'Config', 'Release.xcconfig'),
    `SWIFT_ACTIVE_COMPILATION_CONDITIONS = RELEASE_ONLY\nPRODUCT_BUNDLE_IDENTIFIER = com.openpeach.demo.release\n`
  );

  writeFile(
    path.join(baseDir, 'Sources', 'App.swift'),
    `import SwiftUI

@main
struct DemoApp: App {
    var body: some Scene {
        WindowGroup {
            Text("Hello Workspace")
        }
    }
}
`
  );
  writeFile(
    path.join(baseDir, 'Sources', 'AltApp.swift'),
    `import SwiftUI

struct AltView: View {
    var body: some View { Text("Alt") }
}
`
  );

  writeFile(
    path.join(projPath, 'project.pbxproj'),
    `// !$*UTF8*$!
{
  archiveVersion = 1;
  objects = {
    REF_APP = { isa = PBXFileReference; path = Sources/App.swift; sourceTree = SOURCE_ROOT; };
    REF_ALT = { isa = PBXFileReference; path = Sources/AltApp.swift; sourceTree = SOURCE_ROOT; };
    REF_DBG_XC = { isa = PBXFileReference; path = Config/Debug.xcconfig; sourceTree = SOURCE_ROOT; };
    REF_REL_XC = { isa = PBXFileReference; path = Config/Release.xcconfig; sourceTree = SOURCE_ROOT; };
    BF_APP = { isa = PBXBuildFile; fileRef = REF_APP; };
    BF_ALT = { isa = PBXBuildFile; fileRef = REF_ALT; };
    PH_APP = { isa = PBXSourcesBuildPhase; files = (BF_APP); };
    PH_ALT = { isa = PBXSourcesBuildPhase; files = (BF_ALT); };
    CFG_PROJ_DBG = { isa = XCBuildConfiguration; name = Debug; baseConfigurationReference = REF_DBG_XC; buildSettings = { SDKROOT = iphoneos; }; };
    CFG_PROJ_REL = { isa = XCBuildConfiguration; name = Release; baseConfigurationReference = REF_REL_XC; buildSettings = { SDKROOT = iphoneos; }; };
    CFG_TGT_DBG = { isa = XCBuildConfiguration; name = Debug; buildSettings = { PRODUCT_NAME = DemoApp; }; };
    CFG_TGT_REL = { isa = XCBuildConfiguration; name = Release; buildSettings = { PRODUCT_NAME = DemoApp; }; };
    CFG_ALT_DBG = { isa = XCBuildConfiguration; name = Debug; buildSettings = { PRODUCT_NAME = DemoAlt; }; };
    CL_PROJ = { isa = XCConfigurationList; buildConfigurations = (CFG_PROJ_DBG, CFG_PROJ_REL); };
    CL_APP = { isa = XCConfigurationList; buildConfigurations = (CFG_TGT_DBG, CFG_TGT_REL); };
    CL_ALT = { isa = XCConfigurationList; buildConfigurations = (CFG_ALT_DBG); };
    TGT_APP = {
      isa = PBXNativeTarget;
      name = DemoApp;
      productName = DemoApp;
      productType = "com.apple.product-type.application";
      buildConfigurationList = CL_APP;
      buildPhases = (PH_APP);
    };
    TGT_ALT = {
      isa = PBXNativeTarget;
      name = DemoAlt;
      productName = DemoAlt;
      productType = "com.apple.product-type.application";
      buildConfigurationList = CL_ALT;
      buildPhases = (PH_ALT);
    };
    PROJ_ROOT = {
      isa = PBXProject;
      buildConfigurationList = CL_PROJ;
      targets = (TGT_APP, TGT_ALT);
    };
  };
}
`
  );

  writeFile(
    path.join(workspacePath, 'contents.xcworkspacedata'),
    `<?xml version="1.0" encoding="UTF-8"?>
<Workspace version="1.0">
  <FileRef location="group:DemoApp.xcodeproj"></FileRef>
</Workspace>
`
  );

  writeFile(
    path.join(workspacePath, 'xcshareddata', 'xcschemes', 'DemoRelease.xcscheme'),
    `<?xml version="1.0" encoding="UTF-8"?>
<Scheme version="1.7">
  <BuildAction>
    <BuildActionEntries>
      <BuildActionEntry buildForRunning="YES">
        <BuildableReference
          BlueprintName="DemoApp"
          BuildableName="DemoApp.app"
          ReferencedContainer="container:DemoApp.xcodeproj">
        </BuildableReference>
      </BuildActionEntry>
    </BuildActionEntries>
  </BuildAction>
  <LaunchAction buildConfiguration="Release">
    <BuildableProductRunnable>
      <BuildableReference
        BlueprintName="DemoApp"
        BuildableName="DemoApp.app"
        ReferencedContainer="container:DemoApp.xcodeproj">
      </BuildableReference>
    </BuildableProductRunnable>
    <CommandLineArguments>
      <CommandLineArgument argument="--demo-flag" isEnabled="YES"></CommandLineArgument>
      <CommandLineArgument argument="--disabled-flag" isEnabled="NO"></CommandLineArgument>
    </CommandLineArguments>
    <EnvironmentVariables>
      <EnvironmentVariable key="DEMO_ENV" value="prod" isEnabled="YES"></EnvironmentVariable>
    </EnvironmentVariables>
  </LaunchAction>
</Scheme>
`
  );

  return { workspacePath, projPath };
}

describe('Epic 1.1: xcode-workspace.ts end-to-end wiring', () => {
  test('scanSwiftUIProject accepts .xcworkspace directly and applies scheme target, configuration, xcconfig, args, and env', () => {
    const dir = makeTempDir('openpeach-e11-ws-');
    try {
      const { workspacePath } = makeWorkspaceFixture(dir);

      const relScan = scanSwiftUIProject(workspacePath, { scheme: 'DemoRelease' });
      expect(relScan.rootDir).toBe(dir);
      expect(relScan.workspaceFile).toBe(workspacePath);
      expect(relScan.schemeName).toBe('DemoRelease');
      expect(relScan.primaryTargetName).toBe('DemoApp');
      expect(relScan.buildConfiguration).toBe('Release');
      expect(relScan.compilationConditions).toEqual(['RELEASE_ONLY']);
      expect(relScan.schemeLaunchArguments).toEqual(['--demo-flag']);
      expect(relScan.schemeEnvironmentVariables).toEqual({ DEMO_ENV: 'prod' });

      const dbgScan = scanSwiftUIProject(workspacePath, {
        scheme: 'DemoRelease',
        configuration: 'Debug',
      });
      expect(dbgScan.buildConfiguration).toBe('Debug');
      expect(dbgScan.compilationConditions).toEqual(['DEBUG', 'STAGING_FLAG']);
      expect(dbgScan.sourceSha256).not.toBe(relScan.sourceSha256);

      const altScan = scanSwiftUIProject(workspacePath, { target: 'DemoAlt' });
      expect(altScan.primaryTargetName).toBe('DemoAlt');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('scanSwiftUIProject throws actionable error listing available schemes when requested scheme is missing', () => {
    const dir = makeTempDir('openpeach-e11-noscheme-');
    try {
      const { workspacePath } = makeWorkspaceFixture(dir);
      expect(() => scanSwiftUIProject(workspacePath, { scheme: 'DoesNotExist' })).toThrow(
        SwiftProjectNotFoundError
      );
      try {
        scanSwiftUIProject(workspacePath, { scheme: 'DoesNotExist' });
      } catch (err) {
        expect(String(err)).toContain('DemoRelease');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('scanSwiftUIProject & prepareEphemeralSwiftWasmPackage wire bridging headers, Rust FFI crates, and Cargo.lock enforcement', () => {
    const dir = makeTempDir('openpeach-e11-rust-');
    const cacheRoot = makeTempDir('openpeach-e11-cache-');
    try {
      writeFile(
        path.join(dir, 'include', 'counter.h'),
        `#pragma once\n#include <stdint.h>\nint32_t counter_add(int32_t a, int32_t b);\n`
      );
      writeFile(path.join(dir, 'MyApp-Bridging-Header.h'), `#include "counter.h"\n`);
      writeFile(
        path.join(dir, 'App.swift'),
        `import SwiftUI\n@main struct RustApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n`
      );
      writeFile(
        path.join(dir, 'rust', 'Cargo.toml'),
        `[package]\nname = "counter"\nversion = "0.1.0"\nedition = "2021"\n\n[lib]\ncrate-type = ["staticlib"]\n`
      );
      writeFile(
        path.join(dir, 'MyApp.xcodeproj', 'project.pbxproj'),
        `// !$*UTF8*$!
{
  archiveVersion = 1;
  objects = {
    REF_APP = { isa = PBXFileReference; path = App.swift; sourceTree = SOURCE_ROOT; };
    BF_APP = { isa = PBXBuildFile; fileRef = REF_APP; };
    PH_APP = { isa = PBXSourcesBuildPhase; files = (BF_APP); };
    CFG_DBG = {
      isa = XCBuildConfiguration;
      name = Debug;
      buildSettings = {
        SDKROOT = iphoneos;
        PRODUCT_NAME = RustApp;
        SWIFT_OBJC_BRIDGING_HEADER = "MyApp-Bridging-Header.h";
        HEADER_SEARCH_PATHS = "$(SRCROOT)/include";
        OTHER_LDFLAGS = "-lcounter";
      };
    };
    CL_APP = { isa = XCConfigurationList; buildConfigurations = (CFG_DBG); };
    TGT_APP = {
      isa = PBXNativeTarget;
      name = RustApp;
      productName = RustApp;
      productType = "com.apple.product-type.application";
      buildConfigurationList = CL_APP;
      buildPhases = (PH_APP);
    };
    PROJ = { isa = PBXProject; buildConfigurationList = CL_APP; targets = (TGT_APP); };
  };
}
`
      );

      // Without Cargo.lock, scanner flags MISSING_RUST_CARGO_LOCK and builder refuses cleanly
      const missingLockScan = scanSwiftUIProject(dir);
      expect(missingLockScan.bridgingHeaderPath).toBe(path.join(dir, 'MyApp-Bridging-Header.h'));
      expect(missingLockScan.rustFfiCrates?.length).toBe(1);
      expect(missingLockScan.packageDiagnostics.some((d) => d.code === 'MISSING_RUST_CARGO_LOCK')).toBe(true);
      expect(() => prepareEphemeralSwiftWasmPackage(dir, { cacheRoot })).toThrow(SwiftWasmBuildError);

      // With Cargo.lock + prebuilt wasm32-wasip1/libcounter.a, prepareEphemeralSwiftWasmPackage links it cleanly
      writeFile(path.join(dir, 'rust', 'Cargo.lock'), `# mock lockfile\nversion = 3\n`);
      const prebuiltArchive = path.join(dir, 'rust', 'target', 'wasm32-wasip1', 'release', 'libcounter.a');
      writeFile(prebuiltArchive, '!<arch>\n');

      const prepared = prepareEphemeralSwiftWasmPackage(dir, { cacheRoot });
      expect(prepared.packageSwiftContent).toContain('-import-objc-header');
      expect(prepared.packageSwiftContent).toContain('MyApp-Bridging-Header.h');
      expect(prepared.packageSwiftContent).toContain('libcounter.a');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(cacheRoot, { recursive: true, force: true });
    }
  });

  test('SwiftWasmBuildError surfaces aggregateSwiftMissingApis summary and persists compile log under OPENPEACH_HOME/logs', () => {
    const dir = makeTempDir('openpeach-e11-fail-');
    const fakeHome = makeTempDir('openpeach-e11-home-');
    const cacheRoot = makeTempDir('openpeach-e11-failcache-');
    try {
      writeFile(
        path.join(dir, 'BrokenApp.swift'),
        `import SwiftUI
import TotallyNonExistentAppleKit

@main
struct BrokenApp: App {
    var body: some Scene {
        WindowGroup {
            Text(NoSuchHelperType.value)
        }
    }
}
`
      );

      let caught: unknown;
      try {
        buildSwiftWasmProject(dir, {
          cacheRoot,
          forceRebuild: true,
          env: { ...process.env, OPENPEACH_HOME: fakeHome },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SwiftWasmBuildError);
      const buildErr = caught as SwiftWasmBuildError;
      expect(buildErr.missingApiReport).toBeDefined();
      expect(buildErr.missingApiReport!.missingModules.some((m) => m.module === 'TotallyNonExistentAppleKit')).toBe(true);
      expect(buildErr.message).toContain('Missing modules');
      expect(buildErr.message).toContain('TotallyNonExistentAppleKit');
      expect(buildErr.compileLogPath).toBeDefined();
      expect(fs.existsSync(buildErr.compileLogPath!)).toBe(true);
      expect(buildErr.compileLogPath!.startsWith(path.join(fakeHome, 'logs'))).toBe(true);
      expect(fs.readFileSync(buildErr.compileLogPath!, 'utf8')).toContain('TotallyNonExistentAppleKit');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(fakeHome, { recursive: true, force: true });
      fs.rmSync(cacheRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
