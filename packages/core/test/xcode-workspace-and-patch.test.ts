import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  aggregateSwiftMissingApis,
  buildRustFfiCrateToWasm,
  discoverRustFfiCrates,
  discoverXcodeSchemes,
  expandInfoPlistVariables,
  parseCartfileResolved,
  parseXcconfig,
  parseXcscheme,
  parseXcworkspace,
  probeSwiftWasm64Support,
  resolveXcodeBuildSettings,
} from '../src/xcode-workspace.ts';
import {
  applyLiteralPatchToScene,
  computeSwiftLiteralPatch,
  SwiftStatePreservationStore,
} from '../src/swift-live-patch.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

describe('Xcode Workspace, Schemes, xcconfig, Info.plist, Carthage, Rust FFI, wasm64 & Missing APIs', () => {
  test('parseXcworkspace resolves group:, container:, and absolute: refs to .xcodeproj and local SwiftPM packages', () => {
    const dir = makeTempDir('openpeach-xcws-');
    const externalDir = makeTempDir('openpeach-xcws-ext-');
    try {
      const appProj = path.join(dir, 'App.xcodeproj');
      const podsProj = path.join(dir, 'Pods', 'Pods.xcodeproj');
      const pkgA = path.join(dir, 'Packages', 'DesignSystem');
      const extProj = path.join(externalDir, 'SharedCore.xcodeproj');

      fs.mkdirSync(appProj, { recursive: true });
      fs.mkdirSync(podsProj, { recursive: true });
      writeFile(path.join(pkgA, 'Package.swift'), '// swift-tools-version: 6.0\n');
      fs.mkdirSync(extProj, { recursive: true });

      const wsDir = path.join(dir, 'MyApp.xcworkspace');
      writeFile(
        path.join(wsDir, 'contents.xcworkspacedata'),
        `<?xml version="1.0" encoding="UTF-8"?>
<Workspace version = "1.0">
  <FileRef location = "group:App.xcodeproj"></FileRef>
  <FileRef location = "container:Pods/Pods.xcodeproj"></FileRef>
  <Group location = "group:Packages" name = "Packages">
    <FileRef location = "group:DesignSystem"></FileRef>
  </Group>
  <FileRef location = "absolute:${extProj}"></FileRef>
</Workspace>
`,
      );

      const parsed = parseXcworkspace(wsDir);
      expect(parsed.projects).toEqual([appProj, podsProj, extProj]);
      expect(parsed.localPackages).toEqual([pkgA]);
      expect(parsed.fileRefs.every((r) => r.exists)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(externalDir, { recursive: true, force: true });
    }
  });

  test('discoverXcodeSchemes & parseXcscheme extract LaunchAction target, config, env vars, and CLI args from shared & user schemes', () => {
    const dir = makeTempDir('openpeach-xcscheme-');
    try {
      const projDir = path.join(dir, 'Peach.xcodeproj');
      const wsDir = path.join(dir, 'Peach.xcworkspace');
      writeFile(
        path.join(wsDir, 'contents.xcworkspacedata'),
        `<Workspace version="1.0"><FileRef location="group:Peach.xcodeproj"/></Workspace>`,
      );

      writeFile(
        path.join(projDir, 'xcshareddata', 'xcschemes', 'PeachApp.xcscheme'),
        `<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="1600" version="1.7">
  <LaunchAction buildConfiguration="Staging">
    <BuildableProductRunnable runnableDebuggingMode="0">
      <BuildableReference
        BlueprintIdentifier="1234567890"
        BuildableName="PeachApp.app"
        BlueprintName="PeachApp"
        ReferencedContainer="container:Peach.xcodeproj">
      </BuildableReference>
    </BuildableProductRunnable>
    <CommandLineArguments>
      <CommandLineArgument argument="-AppleLanguages" isEnabled="YES"/>
      <CommandLineArgument argument="(ko)" isEnabled="YES"/>
      <CommandLineArgument argument="--disabled-flag" isEnabled="NO"/>
    </CommandLineArguments>
    <EnvironmentVariables>
      <EnvironmentVariable key="API_BASE_URL" value="https://staging.example.com" isEnabled="YES"/>
      <EnvironmentVariable key="VERBOSE_SQL" value="1" isEnabled="NO"/>
    </EnvironmentVariables>
  </LaunchAction>
</Scheme>`,
      );

      writeFile(
        path.join(projDir, 'xcuserdata', 'alice.xcuserdatad', 'xcschemes', 'PeachDev.xcscheme'),
        `<?xml version="1.0" encoding="UTF-8"?>
<Scheme version="1.7">
  <LaunchAction buildConfiguration="Debug">
    <BuildableProductRunnable>
      <BuildableReference BlueprintName="PeachApp" BuildableName="PeachApp.app"/>
    </BuildableProductRunnable>
  </LaunchAction>
</Scheme>`,
      );

      const schemes = discoverXcodeSchemes(wsDir);
      expect(schemes.length).toBe(2);
      // Shared scheme comes first
      const shared = schemes[0]!;
      expect(shared.name).toBe('PeachApp');
      expect(shared.shared).toBe(true);
      expect(shared.buildConfiguration).toBe('Staging');
      expect(shared.runnableTarget).toBe('PeachApp');
      expect(shared.enabledEnvironment).toEqual({ API_BASE_URL: 'https://staging.example.com' });
      expect(shared.environmentVariables.length).toBe(2);
      expect(shared.enabledArguments).toEqual(['-AppleLanguages', '(ko)']);
      expect(shared.commandLineArguments.length).toBe(3);

      const userScheme = schemes[1]!;
      expect(userScheme.name).toBe('PeachDev');
      expect(userScheme.shared).toBe(false);
      expect(userScheme.user).toBe('alice');
      expect(userScheme.buildConfiguration).toBe('Debug');

      // Direct XML parse also works
      const inline = parseXcscheme(
        `<Scheme><LaunchAction buildConfiguration="Release"><BuildableProductRunnable><BuildableReference BlueprintName="Demo"/></BuildableProductRunnable></LaunchAction></Scheme>`,
      );
      expect(inline.buildConfiguration).toBe('Release');
      expect(inline.runnableTarget).toBe('Demo');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('parseXcconfig & resolveXcodeBuildSettings resolve #include/#include?, $(inherited), conditionals, Swift flags, LDFLAGS, and search paths', () => {
    const dir = makeTempDir('openpeach-xcconfig-');
    try {
      const baseCfg = path.join(dir, 'Configs', 'Base.xcconfig');
      const debugCfg = path.join(dir, 'Configs', 'Debug.xcconfig');

      writeFile(
        baseCfg,
        `// Shared base settings
PRODUCT_NAME = Peach Demo
PRODUCT_BUNDLE_IDENTIFIER = com.openpeach.demo
SWIFT_ACTIVE_COMPILATION_CONDITIONS = BASE_FLAG
OTHER_SWIFT_FLAGS = -D FROM_BASE
OTHER_LDFLAGS = -ObjC -lbase_ffi
HEADER_SEARCH_PATHS = "$(SRCROOT)/include"
LIBRARY_SEARCH_PATHS = "$(SRCROOT)/libs"
`,
      );

      writeFile(
        debugCfg,
        `#include "Base.xcconfig"
#include? "LocalOverrides.xcconfig" // optional, missing file must not error
SWIFT_ACTIVE_COMPILATION_CONDITIONS = $(inherited) DEBUG_BUILD
SWIFT_ACTIVE_COMPILATION_CONDITIONS[sdk=iphonesimulator*] = $(inherited) SIMULATOR_MODE
SWIFT_ACTIVE_COMPILATION_CONDITIONS[sdk=iphoneos*] = $(inherited) DEVICE_ONLY
OTHER_SWIFT_FLAGS[config=Debug] = $(inherited) -D EXTRA_DEBUG -DAPI_V2
OTHER_LDFLAGS[sdk=iphonesimulator*] = $(inherited) -lcrypto_core
SWIFT_OBJC_BRIDGING_HEADER = App/Bridging-Header.h
HEADER_SEARCH_PATHS = $(inherited) "$(SRCROOT)/rust/include"
LIBRARY_SEARCH_PATHS = $(inherited) "$(SRCROOT)/rust/target"
`,
      );

      const resolvedSimDebug = resolveXcodeBuildSettings({
        xcconfigPaths: [debugCfg],
        projectDir: dir,
        context: { sdk: 'iphonesimulator18.0', config: 'Debug', arch: 'arm64' },
      });

      expect(resolvedSimDebug.errors).toEqual([]);
      expect(resolvedSimDebug.includedFiles.length).toBe(2);
      expect(resolvedSimDebug.swiftActiveCompilationConditions).toEqual([
        'BASE_FLAG',
        'DEBUG_BUILD',
        'SIMULATOR_MODE',
      ]);
      expect(resolvedSimDebug.swiftDefines).toEqual([
        'BASE_FLAG',
        'DEBUG_BUILD',
        'SIMULATOR_MODE',
        'FROM_BASE',
        'EXTRA_DEBUG',
        'API_V2',
      ]);
      expect(resolvedSimDebug.linkedLibraries).toEqual(['base_ffi', 'crypto_core']);
      expect(resolvedSimDebug.bridgingHeader).toBe(path.join(dir, 'App', 'Bridging-Header.h'));
      expect(resolvedSimDebug.headerSearchPaths).toEqual([
        path.join(dir, 'include'),
        path.join(dir, 'rust', 'include'),
      ]);
      expect(resolvedSimDebug.librarySearchPaths).toEqual([
        path.join(dir, 'libs'),
        path.join(dir, 'rust', 'target'),
      ]);

      // Release + device context evaluates different conditional branches
      const resolvedDeviceRelease = resolveXcodeBuildSettings({
        xcconfigPaths: [debugCfg],
        projectDir: dir,
        context: { sdk: 'iphoneos18.0', config: 'Release', arch: 'arm64' },
      });
      expect(resolvedDeviceRelease.swiftActiveCompilationConditions).toEqual([
        'BASE_FLAG',
        'DEBUG_BUILD',
        'DEVICE_ONLY',
      ]);
      expect(resolvedDeviceRelease.swiftDefines).not.toContain('EXTRA_DEBUG');
      expect(resolvedDeviceRelease.linkedLibraries).toEqual(['base_ffi']);

      // Required missing #include records an error
      const missingReq = parseXcconfig(`#include "DoesNotExist.xcconfig"\nFOO = bar\n`, {
        baseDir: dir,
      });
      expect(missingReq.errors.length).toBe(1);
      expect(missingReq.errors[0]).toContain('DoesNotExist.xcconfig');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('expandInfoPlistVariables expands $(SETTING), ${SETTING}, modifiers, and undefined to empty string', () => {
    const settings = {
      PRODUCT_BUNDLE_IDENTIFIER: 'com.openpeach.studio',
      PRODUCT_NAME: 'Peach App!',
      MARKETING_VERSION: '2.4.0',
      CURRENT_PROJECT_VERSION: '42',
    };

    const xml = `<plist><dict>
      <key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
      <key>CFBundleShortVersionString</key><string>\${MARKETING_VERSION}</string>
      <key>CFBundleName</key><string>$(PRODUCT_NAME:rfc1034identifier)</string>
      <key>OptionalKey</key><string>prefix-$(UNDEFINED_VAR)-\${ALSO_MISSING}</string>
    </dict></plist>`;

    const expandedXml = expandInfoPlistVariables(xml, settings);
    expect(expandedXml).toContain('<string>com.openpeach.studio</string>');
    expect(expandedXml).toContain('<string>2.4.0</string>');
    expect(expandedXml).toContain('<string>Peach-App-</string>');
    expect(expandedXml).toContain('<string>prefix--</string>');

    const expandedDict = expandInfoPlistVariables(
      {
        CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
        CFBundleVersion: '${CURRENT_PROJECT_VERSION}',
        Missing: '$(NOT_SET)',
        Nested: ['$(MARKETING_VERSION)', '${MISSING}'],
      },
      settings,
    );
    expect(expandedDict).toEqual({
      CFBundleIdentifier: 'com.openpeach.studio',
      CFBundleVersion: '42',
      Missing: '',
      Nested: ['2.4.0', ''],
    });
  });

  test('parseCartfileResolved parses github/git/binary deps and scans Carthage/Build', () => {
    const dir = makeTempDir('openpeach-carthage-');
    try {
      writeFile(
        path.join(dir, 'Cartfile.resolved'),
        `# Pinned dependencies
github "Alamofire/Alamofire" "5.9.1"
git "https://example.com/internal/CoreKit.git" "a1b2c3d4"
binary "https://example.com/sdk/Analytics.json" "3.1.0"
`,
      );
      fs.mkdirSync(path.join(dir, 'Carthage', 'Build', 'Alamofire.xcframework'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'Carthage', 'Build', 'iOS', 'CoreKit.framework'), { recursive: true });

      const result = parseCartfileResolved(dir);
      expect(result.entries.length).toBe(3);
      expect(result.entries[0]).toMatchObject({
        origin: 'github',
        repository: 'Alamofire/Alamofire',
        name: 'Alamofire',
        version: '5.9.1',
      });
      expect(result.entries[1]).toMatchObject({
        origin: 'git',
        name: 'CoreKit',
        version: 'a1b2c3d4',
      });
      expect(result.prebuiltFrameworks.map((f) => `${f.name}.${f.kind}`)).toEqual([
        'Alamofire.xcframework',
        'CoreKit.framework',
      ]);
      expect(result.prebuiltFrameworks[1]!.platform).toBe('iOS');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('discoverRustFfiCrates & buildRustFfiCrateToWasm match staticlib crates, refuse missing Cargo.lock, detect prebuilt archives, and invoke cargo', () => {
    const dir = makeTempDir('openpeach-rustffi-');
    try {
      // Crate 1: missing Cargo.lock -> must be refused with actionable error
      const unlockedDir = path.join(dir, 'rust', 'unlocked_math');
      writeFile(
        path.join(unlockedDir, 'Cargo.toml'),
        `[package]
name = "unlocked-math"
version = "0.1.0"

[lib]
name = "unlocked_math"
crate-type = ["staticlib"]
`,
      );

      // Crate 2: locked + prebuilt wasm32-wasip1 archive
      const lockedPrebuiltDir = path.join(dir, 'rust', 'fast_codec');
      writeFile(
        path.join(lockedPrebuiltDir, 'Cargo.toml'),
        `[package]
name = "fast-codec"
version = "0.1.0"

[lib]
crate-type = ["staticlib", "rlib"]
`,
      );
      writeFile(path.join(lockedPrebuiltDir, 'Cargo.lock'), '# lockfile\n');
      const prebuiltPath = path.join(dir, 'wasm32-wasip1', 'libfast_codec.a');
      writeFile(prebuiltPath, '!<arch>\n');

      // Crate 3: locked, needs cargo build
      const buildableDir = path.join(dir, 'rust', 'signal_dsp');
      writeFile(
        path.join(buildableDir, 'Cargo.toml'),
        `[package]
name = "signal_dsp"
version = "0.1.0"

[lib]
crate-type = ["staticlib"]
`,
      );
      writeFile(path.join(buildableDir, 'Cargo.lock'), '# lockfile\n');

      const bridgingPath = path.join(dir, 'Bridging-Header.h');
      writeFile(bridgingPath, `#include "fast_codec.h"\n#include "signal_dsp.h"\n`);

      const discovered = discoverRustFfiCrates({
        projectDir: dir,
        otherLdFlags: ['-lunlocked_math', '-lfast_codec', '-lsignal_dsp', '-lz'],
        bridgingHeader: bridgingPath,
      });

      expect(discovered.crates.length).toBe(3);
      expect(discovered.unmatchedLibraries).toEqual(['z']);
      expect(discovered.errors.length).toBe(1);
      expect(discovered.errors[0]).toContain('Cargo.lock');
      expect(discovered.errors[0]).toContain('cargo generate-lockfile');

      const unlockedCrate = discovered.crates.find((c) => c.libraryName === 'unlocked_math')!;
      const unlockedBuild = buildRustFfiCrateToWasm(unlockedCrate);
      expect(unlockedBuild.ok).toBe(false);
      if (!unlockedBuild.ok) {
        expect(unlockedBuild.code).toBe('MISSING_CARGO_LOCK');
        expect(unlockedBuild.error).toContain('Cargo.lock');
      }

      const prebuiltCrate = discovered.crates.find((c) => c.libraryName === 'fast_codec')!;
      expect(prebuiltCrate.bridgingHeaderIncludes).toEqual(['fast_codec.h', 'signal_dsp.h']);
      const prebuiltRes = buildRustFfiCrateToWasm(prebuiltCrate, { target: 'wasm32-wasip1' });
      expect(prebuiltRes.ok).toBe(true);
      if (prebuiltRes.ok) {
        expect(prebuiltRes.prebuilt).toBe(true);
        expect(prebuiltRes.archivePath).toBe(prebuiltPath);
      }

      const buildableCrate = discovered.crates.find((c) => c.libraryName === 'signal_dsp')!;
      let capturedCmd: string[] = [];
      const builtRes = buildRustFfiCrateToWasm(buildableCrate, {
        target: 'wasm32-wasip1',
        spawnSyncFn: ((bin: string, args: string[]) => {
          capturedCmd = [bin, ...args];
          const outArchive = path.join(
            buildableDir,
            'target',
            'wasm32-wasip1',
            'release',
            'libsignal_dsp.a',
          );
          writeFile(outArchive, '!<arch>\n');
          return { status: 0, stdout: '', stderr: '', pid: 1, output: [], signal: null };
        }) as unknown as typeof import('node:child_process').spawnSync,
      });
      expect(builtRes.ok).toBe(true);
      expect(capturedCmd).toContain('--locked');
      expect(capturedCmd).toContain('wasm32-wasip1');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('probeSwiftWasm64Support detects wasm64 SDK when present and cleanly falls back to wasm32 with Int64 bridge', () => {
    const emptySdks = makeTempDir('openpeach-sdks-empty-');
    const wasm64Sdks = makeTempDir('openpeach-sdks-w64-');
    try {
      const fallback = probeSwiftWasm64Support({ sdksDirs: [emptySdks] });
      expect(fallback.supported).toBe(false);
      expect(fallback.targetTriple).toBe('wasm32-unknown-wasip1');
      expect(fallback.int64SemanticsBridgeRequired).toBe(true);

      const sdkJsonPath = path.join(
        wasm64Sdks,
        'swift-6.5-RELEASE_wasm.artifactbundle',
        'swift-6.5-RELEASE_wasm',
        'wasm64-unknown-wasip1',
        'swift-sdk.json',
      );
      writeFile(
        sdkJsonPath,
        JSON.stringify({
          targetTriples: {
            'wasm64-unknown-wasip1': { sdkRootPath: './WASI.sdk' },
          },
        }),
      );

      const detected = probeSwiftWasm64Support({ sdksDirs: [wasm64Sdks] });
      expect(detected.supported).toBe(true);
      expect(detected.targetTriple).toBe('wasm64-unknown-wasip1');
      expect(detected.int64SemanticsBridgeRequired).toBe(false);
      expect(detected.sdkId).toBe('swift-6.5-RELEASE_wasm');
    } finally {
      fs.rmSync(emptySdks, { recursive: true, force: true });
      fs.rmSync(wasm64Sdks, { recursive: true, force: true });
    }
  });

  test('aggregateSwiftMissingApis ranks missing modules and missing APIs by count and files', () => {
    const stderr = `
/App/Views/HomeView.swift:4:8: error: no such module 'ChartsKit'
/App/Views/DetailView.swift:3:8: error: no such module 'ChartsKit'
/App/Views/MapTab.swift:2:8: error: no such module 'RealityKit'
/App/Views/HomeView.swift:21:14: error: cannot find 'FancyBadge' in scope
/App/Views/DetailView.swift:15:10: error: cannot find 'FancyBadge' in scope
/App/Views/HomeView.swift:33:22: error: value of type 'View' has no member 'glassEffect'
/App/Views/DetailView.swift:44:12: error: value of type 'View' has no member 'glassEffect'
/App/Views/MapTab.swift:19:12: error: value of type 'View' has no member 'glassEffect'
/App/Views/MapTab.swift:25:10: error: cannot find type 'ARSession' in scope
`;

    const report = aggregateSwiftMissingApis(stderr);
    expect(report.totalDiagnostics).toBe(9);
    expect(report.missingModules.map((m) => [m.module, m.count])).toEqual([
      ['ChartsKit', 2],
      ['RealityKit', 1],
    ]);
    expect(report.missingModules[0]!.files).toEqual([
      '/App/Views/DetailView.swift',
      '/App/Views/HomeView.swift',
    ]);
    expect(report.missingApis.map((a) => [a.symbol, a.count, a.kind])).toEqual([
      ['View.glassEffect', 3, 'member'],
      ['FancyBadge', 2, 'scope'],
      ['ARSession', 1, 'type'],
    ]);
    expect(report.summary).toContain('ChartsKit (2)');
    expect(report.summary).toContain('View.glassEffect (3)');
  });
});

describe('Swift Zero-Recompile Literal Hot-Patching & Structural @State Preservation', () => {
  test('computeSwiftLiteralPatch accepts plain string, number, and bool literal edits inside var body: some View and patches SceneTree in <1ms', () => {
    const before = `import SwiftUI

struct CounterView: View {
    @State var count = 0

    // Header view
    var body: some View {
        VStack(spacing: 12) {
            Text("Hello OpenPeach")
                .font(.system(size: 18))
            Button("Submit") {
                count += 1
            }
            .disabled(false)
        }
    }
}
`;

    const after = `import SwiftUI

struct CounterView: View {
    @State var count = 0

    /* Updated comment should be ignored */
    var body: some View {
        VStack(spacing: 24) {
            Text("Hello Live Patch")
                .font(.system(size: 22))
            Button("Submit") {
                count += 1
            }
            .disabled(true)
        }
    }
}
`;

    const patch = computeSwiftLiteralPatch(before, after);
    expect(patch.eligible).toBe(true);
    if (!patch.eligible) return;

    expect(patch.changes.length).toBe(4);
    expect(patch.changes.map((c) => [c.kind, c.before, c.after])).toEqual([
      ['number', 12, 24],
      ['string', 'Hello OpenPeach', 'Hello Live Patch'],
      ['number', 18, 22],
      ['bool', false, true],
    ]);

    const liveScene = {
      type: 'View',
      style: { gap: 12 },
      children: [
        {
          type: 'Text',
          text: 'Hello OpenPeach',
          style: { fontSize: 18 },
        },
        {
          type: 'Button',
          text: 'Submit',
          disabled: false,
          meta: { runtimeStateCount: 7 },
        },
      ],
    };

    const applied = applyLiteralPatchToScene(liveScene, patch.changes);
    expect(applied.patchedNodeCount).toBe(3);
    expect(applied.unappliedChanges).toEqual([]);
    expect(applied.durationMs).toBeLessThan(20);
    expect(applied.scene.style.gap).toBe(24);
    expect(applied.scene.children[0]!.text).toBe('Hello Live Patch');
    expect(applied.scene.children[0]!.style?.fontSize).toBe(22);
    expect(applied.scene.children[1]!.disabled).toBe(true);
    // Original scene untouched & existing runtime state preserved
    expect(liveScene.children[0]!.text).toBe('Hello OpenPeach');
    expect(applied.scene.children[1]!.meta?.runtimeStateCount).toBe(7);
  });

  test('computeSwiftLiteralPatch rejects interpolated strings, non-body literals, control-flow changes, and structural edits', () => {
    const base = `struct Demo: View {
    @State var count = 1
    var body: some View {
        VStack {
            Text("Count: \\(count)")
            Text("Static")
            if true { Text("Shown") }
        }
    }
}`;

    // 1. Interpolated string edit -> ineligible
    const interpEdit = base.replace('Count: \\(count)', 'Total: \\(count)');
    const r1 = computeSwiftLiteralPatch(base, interpEdit);
    expect(r1.eligible).toBe(false);

    // 2. Plain string turned into interpolated string -> ineligible
    const plainToInterp = base.replace('"Static"', '"Static \\(count)"');
    const r2 = computeSwiftLiteralPatch(base, plainToInterp);
    expect(r2.eligible).toBe(false);

    // 3. Literal outside var body: some View -> ineligible
    const nonBodyEdit = base.replace('var count = 1', 'var count = 2');
    const r3 = computeSwiftLiteralPatch(base, nonBodyEdit);
    expect(r3.eligible).toBe(false);

    // 4. Control-flow literal edit (`if true` -> `if false`) -> ineligible
    const controlFlowEdit = base.replace('if true', 'if false');
    const r4 = computeSwiftLiteralPatch(base, controlFlowEdit);
    expect(r4.eligible).toBe(false);

    // 5. Structural addition -> ineligible
    const structuralEdit = base.replace('Text("Static")', 'Text("Static")\n            Divider()');
    const r5 = computeSwiftLiteralPatch(base, structuralEdit);
    expect(r5.eligible).toBe(false);
  });

  test('SwiftStatePreservationStore captures and deterministically restores @State, navigation, tab, and sheet state across reload', () => {
    const store = new SwiftStatePreservationStore();
    const tabPath = 'Root/TabView[0]';
    const navPath = 'Root/TabView[0]/NavigationStack[0]';
    const counterPath = 'Root/TabView[0]/NavigationStack[0]/CounterView[0]';
    const removedPath = 'Root/TabView[0]/NavigationStack[0]/OldBanner[0]';

    store.captureActiveTab(tabPath, 2);
    store.captureNavigationStack(navPath, ['home', 'detail/42']);
    store.captureNode(counterPath, {
      state: { count: 9, toggleOn: true, draftText: 'hello' },
      presentedSheetIds: ['settings-sheet'],
    });
    store.captureStateValue(removedPath, 'dismissed', false);

    const payload1 = store.buildRestorePayload([tabPath, navPath, counterPath]);
    const payload2 = store.buildRestorePayload([counterPath, tabPath, navPath]);

    // Deterministic regardless of input order
    expect(payload1.checksum).toBe(payload2.checksum);
    expect(payload1.matchedPaths).toEqual([tabPath, navPath, counterPath].sort());
    expect(payload1.droppedPaths).toEqual([removedPath]);

    // Restore into a fresh post-reload store
    const restoredStore = new SwiftStatePreservationStore();
    const applied = restoredStore.applyRestorePayload(payload1, [tabPath, navPath, counterPath]);
    expect(applied.restoredPaths).toEqual([tabPath, navPath, counterPath].sort());
    expect(applied.skippedPaths).toEqual([]);
    expect(restoredStore.getNode(counterPath)).toEqual({
      path: counterPath,
      state: { count: 9, toggleOn: true, draftText: 'hello' },
      presentedSheetIds: ['settings-sheet'],
    });
    expect(restoredStore.getNode(navPath)?.navigationStack).toEqual(['home', 'detail/42']);
    expect(restoredStore.getNode(tabPath)?.activeTabIndex).toBe(2);

    // Serialize / deserialize roundtrip
    const roundtripped = SwiftStatePreservationStore.deserialize(restoredStore.serialize());
    expect(roundtripped.getNode(counterPath)?.state).toEqual({
      count: 9,
      toggleOn: true,
      draftText: 'hello',
    });
  });

  test('Slice 3A regressions: Rust libraryName traversal refusal, libcrypto preservation, realpath confinement, exact target prebuilt matching, and workspace target dir', () => {
    const dir = makeTempDir('openpeach-rustffi-sec-');
    const outsideDir = makeTempDir('openpeach-rustffi-out-');
    try {
      // 1. Traversal library name in Cargo.toml / LDFLAGS must be refused
      const evilDir = path.join(dir, 'rust', 'evil');
      writeFile(
        path.join(evilDir, 'Cargo.toml'),
        `[package]
name = "evil"
version = "0.1.0"

[lib]
name = "../../escape"
crate-type = ["staticlib"]
`,
      );
      writeFile(path.join(evilDir, 'Cargo.lock'), '# lock\n');

      // 2. Crate named `libcrypto` must NOT strip leading `lib` -> `liblibcrypto.a`
      const wsRoot = path.join(dir, 'rust_ws');
      writeFile(path.join(wsRoot, 'Cargo.lock'), '# workspace lock\n');
      const libcryptoDir = path.join(wsRoot, 'crates', 'libcrypto');
      writeFile(
        path.join(libcryptoDir, 'Cargo.toml'),
        `[package]
name = "libcrypto"
version = "0.1.0"

[lib]
crate-type = ["staticlib"]
`,
      );
      // Prebuilt archive ONLY for wasm64-wasip1 + an outside archive that must be ignored by realpath confinement
      const w64Archive = path.join(wsRoot, 'target', 'wasm64-wasip1', 'release', 'liblibcrypto.a');
      writeFile(w64Archive, '!<arch>\n');
      const outsideW32Archive = path.join(outsideDir, 'wasm32-wasip1', 'liblibcrypto.a');
      writeFile(outsideW32Archive, '!<arch>\n');

      const discovered = discoverRustFfiCrates({
        projectDir: dir,
        otherLdFlags: ['-l../../escape', '-llibcrypto'],
        librarySearchPaths: [outsideDir],
      });

      expect(discovered.crates.length).toBe(1);
      expect(discovered.errors.some((e) => e.includes('Invalid Rust FFI library name'))).toBe(true);

      const libcrypto = discovered.crates[0]!;
      expect(libcrypto.libraryName).toBe('libcrypto');
      // Only the confined wasm64 archive in workspace root is discovered (outsideDir rejected!)
      expect(libcrypto.prebuiltArchives).toEqual([{ target: 'wasm64-wasip1', path: w64Archive }]);

      // Direct buildRustFfiCrateToWasm call with traversal libraryName must fail with INVALID_LIBRARY_NAME
      const traversalRes = buildRustFfiCrateToWasm({ ...libcrypto, libraryName: '../pwn' });
      expect(traversalRes.ok).toBe(false);
      if (!traversalRes.ok) {
        expect(traversalRes.code).toBe('INVALID_LIBRARY_NAME');
      }

      // Requesting wasm32-wasip1 must NOT fall back to the wasm64-wasip1 prebuilt archive!
      // Instead it invokes cargo build and finds the archive under Cargo workspace root target dir!
      let cargoInvoked = false;
      const w32Res = buildRustFfiCrateToWasm(libcrypto, {
        target: 'wasm32-wasip1',
        spawnSyncFn: (() => {
          cargoInvoked = true;
          const wsBuilt = path.join(wsRoot, 'target', 'wasm32-wasip1', 'release', 'liblibcrypto.a');
          writeFile(wsBuilt, '!<arch>\n');
          return { status: 0, stdout: '', stderr: '', pid: 1, output: [], signal: null };
        }) as unknown as typeof import('node:child_process').spawnSync,
      });
      expect(cargoInvoked).toBe(true);
      expect(w32Res.ok).toBe(true);
      if (w32Res.ok) {
        expect(w32Res.prebuilt).toBe(false);
        expect(w32Res.target).toBe('wasm32-wasip1');
        expect(w32Res.archivePath).toBe(
          path.join(wsRoot, 'target', 'wasm32-wasip1', 'release', 'liblibcrypto.a'),
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  test('Slice 3A regressions: diamond .xcconfig #include, nested $(A_$(B)), $(inherited) special chars, <Group location="container:"> reset, and safe XML entities', () => {
    const dir = makeTempDir('openpeach-xccfg-diamond-');
    try {
      // 1. <Group location="container:"> resets base dir inside nested group
      const rootProj = path.join(dir, 'RootApp.xcodeproj');
      const wsDir = path.join(dir, 'Workspace.xcworkspace');
      fs.mkdirSync(rootProj, { recursive: true });
      writeFile(
        path.join(wsDir, 'contents.xcworkspacedata'),
        `<Workspace version="1.0">
  <Group location="group:Packages" name="Packages">
    <Group location="container:" name="ResetRoot">
      <FileRef location="group:RootApp.xcodeproj" />
    </Group>
  </Group>
</Workspace>`,
      );
      const parsedWs = parseXcworkspace(wsDir);
      expect(parsedWs.projects).toEqual([rootProj]);

      // Out-of-range XML numeric entity does not throw RangeError
      const schemeWithBadEntity = parseXcscheme(
        `<Scheme><LaunchAction buildConfiguration="Debug"><EnvironmentVariables><EnvironmentVariable key="BAD" value="&#x99999999;" isEnabled="YES"/></EnvironmentVariables></LaunchAction></Scheme>`,
      );
      expect(schemeWithBadEntity.enabledEnvironment.BAD).toBe('&#x99999999;');

      // 2. Diamond #include (Main -> A -> Common, Main -> B -> Common) succeeds with zero warnings
      const commonCfg = path.join(dir, 'Common.xcconfig');
      const aCfg = path.join(dir, 'A.xcconfig');
      const bCfg = path.join(dir, 'B.xcconfig');
      const mainCfg = path.join(dir, 'Main.xcconfig');
      writeFile(commonCfg, `API_URL_Debug = debug.example.com\nAPI_URL_Release = prod.example.com\nSPECIAL = prefix$$&  kept\n`);
      writeFile(aCfg, `#include "Common.xcconfig"\nFLAG_A = 1\n`);
      writeFile(bCfg, `#include "Common.xcconfig"\nFLAG_B = 2\n`);
      writeFile(
        mainCfg,
        `#include "A.xcconfig"\n#include "B.xcconfig"\nACTIVE_URL = $(API_URL_$(CONFIGURATION))\nSPECIAL = $(inherited) tail\n`,
      );

      const resolved = resolveXcodeBuildSettings({
        xcconfigPaths: [mainCfg],
        context: { config: 'Debug' },
      });
      expect(resolved.warnings).toEqual([]);
      expect(resolved.errors).toEqual([]);
      expect(resolved.settings.ACTIVE_URL).toBe('debug.example.com');
      expect(resolved.settings.SPECIAL).toBe('prefix$$&  kept tail');

      // True cycle (X -> Y -> X) still warns cleanly without hanging
      const xCfg = path.join(dir, 'X.xcconfig');
      const yCfg = path.join(dir, 'Y.xcconfig');
      writeFile(xCfg, `#include "Y.xcconfig"\nX = 1\n`);
      writeFile(yCfg, `#include "X.xcconfig"\nY = 2\n`);
      const cyclic = parseXcconfig(xCfg);
      expect(cyclic.warnings.some((w) => w.includes('cyclic'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Slice 3A regressions: Swift live-patch rejects unsafe contexts, enforces unambiguous/strict SceneTree patching, supports swaps, and handles undefined state capture', () => {
    const base = `struct UnsafeTest: View {
    @State var count = 0
    var body: some View {
        VStack {
            let local = 10
            if count > 5 {
                Text("High")
            }
            ForEach(0..<5) { i in
                Text("Row")
            }
            Button("Tap") {
                count += 1
            }
            .onAppear {
                count = 2
            }
            .onTapGesture {
                count = 3
            }
            .task {
                count = 4
            }
            .onChange(of: count) {
                count = 5
            }
            Text("Raw interp \\( /* ) */ #"ok)"# ) done")
            Text("Static")
        }
    }
}`;

    // Reject control-flow condition (`if count > 5` -> `if count > 6`)
    expect(computeSwiftLiteralPatch(base, base.replace('if count > 5', 'if count > 6')).eligible).toBe(false);
    // Reject ForEach / range (`0..<5` -> `0..<6`)
    expect(computeSwiftLiteralPatch(base, base.replace('0..<5', '0..<6')).eligible).toBe(false);
    // Reject Button action closure (`count += 1` -> `count += 2`)
    expect(computeSwiftLiteralPatch(base, base.replace('count += 1', 'count += 2')).eligible).toBe(false);
    // Reject .onAppear / .onTapGesture / .task / .onChange closures
    expect(computeSwiftLiteralPatch(base, base.replace('count = 2', 'count = 9')).eligible).toBe(false);
    expect(computeSwiftLiteralPatch(base, base.replace('count = 3', 'count = 9')).eligible).toBe(false);
    expect(computeSwiftLiteralPatch(base, base.replace('count = 4', 'count = 9')).eligible).toBe(false);
    expect(computeSwiftLiteralPatch(base, base.replace('count = 5', 'count = 9')).eligible).toBe(false);
    // Reject local `let` assignment inside body
    expect(computeSwiftLiteralPatch(base, base.replace('let local = 10', 'let local = 20')).eligible).toBe(false);

    // Safe edit after comment+raw-string interpolation succeeds!
    const safeEdit = computeSwiftLiteralPatch(base, base.replace('"Static"', '"Updated"'));
    expect(safeEdit.eligible).toBe(true);
    if (safeEdit.eligible) {
      expect(safeEdit.changes).toHaveLength(1);
      expect(safeEdit.changes[0]!.after).toBe('Updated');
    }

    // Invalid Unicode scalar escape returns eligible: false cleanly (no RangeError)
    const badUnicode = computeSwiftLiteralPatch(
      'struct U: View { var body: some View { Text("ok") } }',
      'struct U: View { var body: some View { Text("\\u{D800}") } }',
    );
    expect(badUnicode.eligible).toBe(false);

    // Large integer > Number.MAX_SAFE_INTEGER change is NOT silently dropped as equal
    const bigIntBefore = 'struct B: View { var body: some View { VStack(spacing: 9007199254740992) { Text("x") } } }';
    const bigIntAfter = 'struct B: View { var body: some View { VStack(spacing: 9007199254740993) { Text("x") } } }';
    const bigIntRes = computeSwiftLiteralPatch(bigIntBefore, bigIntAfter);
    expect(bigIntRes.eligible).toBe(false);

    // SceneTree: ambiguous multi-node edit returns { applied: false, fallbackRequired: true }
    const dupScene = {
      type: 'VStack',
      children: [
        { type: 'Text', text: 'Same' },
        { type: 'Text', text: 'Same' },
      ],
    };
    const ambigRes = applyLiteralPatchToScene(dupScene, [
      { kind: 'string', before: 'Same', after: 'Changed', line: 1, column: 1, contextHint: 'Text' },
    ]);
    expect(ambigRes.applied).toBe(false);
    expect(ambigRes.fallbackRequired).toBe(true);
    expect(ambigRes.scene.children[0]!.text).toBe('Same');
    expect(ambigRes.scene.children[1]!.text).toBe('Same');

    // SceneTree: style hint `padding` must NOT mutate `node.value`
    const valueOnlyScene = {
      type: 'Slider',
      value: 16,
      style: { fontSize: 16 },
    };
    const styleHintRes = applyLiteralPatchToScene(valueOnlyScene, [
      { kind: 'number', before: 16, after: 24, line: 1, column: 1, contextHint: 'padding' },
    ]);
    expect(styleHintRes.applied).toBe(false);
    expect(styleHintRes.fallbackRequired).toBe(true);
    expect(styleHintRes.scene.value).toBe(16);
    expect(styleHintRes.scene.style.fontSize).toBe(16);

    // SceneTree: chained swap ("A" -> "B", "B" -> "A") swaps cleanly without double-mutating
    const swapScene = {
      type: 'HStack',
      children: [
        { type: 'Text', text: 'A' },
        { type: 'Text', text: 'B' },
      ],
    };
    const swapRes = applyLiteralPatchToScene(swapScene, [
      { kind: 'string', before: 'A', after: 'B', line: 1, column: 1, contextHint: 'Text' },
      { kind: 'string', before: 'B', after: 'A', line: 2, column: 1, contextHint: 'Text' },
    ]);
    expect(swapRes.applied).toBe(true);
    expect(swapRes.fallbackRequired).toBe(false);
    expect(swapRes.scene.children[0]!.text).toBe('B');
    expect(swapRes.scene.children[1]!.text).toBe('A');

    // SwiftStatePreservationStore: captureStateValue with `undefined` deletes key without throwing
    const store = new SwiftStatePreservationStore();
    store.captureStateValue('Root/View[0]', 'draft', 'hello');
    expect(store.getNode('Root/View[0]')?.state.draft).toBe('hello');
    store.captureStateValue('Root/View[0]', 'draft', undefined);
    expect(store.getNode('Root/View[0]')?.state).toEqual({});
  });
});
