import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  deriveSwiftPackageIdentity,
  parsePackageResolved,
  parsePackageSwiftDependencies,
  scanSwiftUIProject,
} from '../src/swiftui-project-scanner.ts';
import {
  buildSwiftWasmProject,
  prepareEphemeralSwiftWasmPackage,
} from '../src/swiftwasm-builder.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

function initCleanGitRepo(dir: string): void {
  const init = Bun.spawnSync(['git', 'init', '-q'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(init.exitCode).toBe(0);
  Bun.spawnSync(['git', 'config', 'user.email', 'test@openpeach.dev'], { cwd: dir });
  Bun.spawnSync(['git', 'config', 'user.name', 'OpenPeach Test'], { cwd: dir });
  const add = Bun.spawnSync(['git', 'add', '-A'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(add.exitCode).toBe(0);
  const commit = Bun.spawnSync(['git', 'commit', '-q', '-m', 'initial fixture'], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(commit.exitCode).toBe(0);
}

function assertZeroGitDiff(dir: string): void {
  const status = Bun.spawnSync(['git', 'status', '--porcelain'], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(status.exitCode).toBe(0);
  expect(new TextDecoder().decode(status.stdout).trim()).toBe('');

  const diff = Bun.spawnSync(['git', 'diff'], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(diff.exitCode).toBe(0);
  expect(new TextDecoder().decode(diff.stdout).trim()).toBe('');
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Todo 18: Non-Mutating External SwiftPM Dependency Resolver', () => {
  test('deriveSwiftPackageIdentity normalizes HTTPS, SSH, .git, and local paths', () => {
    expect(deriveSwiftPackageIdentity('https://github.com/apple/swift-collections.git')).toBe(
      'swift-collections'
    );
    expect(deriveSwiftPackageIdentity('https://github.com/pointfreeco/swift-parsing/')).toBe(
      'swift-parsing'
    );
    expect(deriveSwiftPackageIdentity('git@github.com:apple/swift-algorithms.git')).toBe(
      'swift-algorithms'
    );
    expect(deriveSwiftPackageIdentity('../LocalHelperKit')).toBe('localhelperkit');
  });

  describe('Happy path (a): Package.swift + Package.resolved v2', () => {
    test('parses .package(url:from:/exact:/branch:), product names, and v2 pins; emits pinned ephemeral Package.swift with 0-line git diff', () => {
      const fixtureDir = makeTempDir('openpeach-t18-swiftpm-v2-');
      const cacheRoot = makeTempDir('openpeach-t18-cache-v2-');

      fs.mkdirSync(path.join(fixtureDir, 'Sources/DemoApp'), { recursive: true });
      fs.writeFileSync(
        path.join(fixtureDir, 'Sources/DemoApp/DemoApp.swift'),
        `import SwiftUI

@main
struct DemoApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        Text("Hello SwiftPM")
    }
}
`,
        'utf8'
      );

      fs.writeFileSync(
        path.join(fixtureDir, 'Package.swift'),
        `// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "DemoApp",
    dependencies: [
        // Commented-out dependency must be ignored:
        // .package(url: "https://github.com/example/ignored-pkg.git", from: "9.9.9"),
        .package(url: "https://github.com/apple/swift-collections.git", from: "1.1.0"),
        .package(url: "https://github.com/apple/swift-algorithms.git", exact: "1.2.0"),
        .package(url: "https://github.com/pointfreeco/swift-identified-collections.git", branch: "main"),
    ],
    targets: [
        .executableTarget(
            name: "DemoApp",
            dependencies: [
                .product(name: "OrderedCollections", package: "swift-collections"),
                .product(name: "DequeModule", package: "swift-collections"),
                .product(name: "Algorithms", package: "swift-algorithms"),
                .product(name: "IdentifiedCollections", package: "swift-identified-collections"),
            ]
        ),
    ]
)
`,
        'utf8'
      );

      fs.writeFileSync(
        path.join(fixtureDir, 'Package.resolved'),
        JSON.stringify(
          {
            pins: [
              {
                identity: 'swift-collections',
                kind: 'remoteSourceControl',
                location: 'https://github.com/apple/swift-collections.git',
                state: {
                  revision: '94cf62b3ba8d4bed62680a282d4c25f9c63c2efb',
                  version: '1.1.2',
                },
              },
              {
                identity: 'swift-algorithms',
                kind: 'remoteSourceControl',
                location: 'https://github.com/apple/swift-algorithms.git',
                state: {
                  revision: 'f6919dfc309e7f1b56224378b11e28bab5bccc42',
                  version: '1.2.0',
                },
              },
              {
                identity: 'swift-identified-collections',
                kind: 'remoteSourceControl',
                location: 'https://github.com/pointfreeco/swift-identified-collections.git',
                state: {
                  branch: 'main',
                  revision: '2f5ab6e091dd032b63dacbda052405756010dc3b',
                },
              },
            ],
            version: 2,
          },
          null,
          2
        ),
        'utf8'
      );

      initCleanGitRepo(fixtureDir);

      // Scan read-only
      const scan = scanSwiftUIProject(fixtureDir);
      expect(scan.projectType).toBe('swiftpm');
      expect(scan.packageDiagnostics).toEqual([]);
      expect(scan.resolvedPins.length).toBe(3);
      expect(scan.swiftPackageDependencies.length).toBe(3);

      const collections = scan.swiftPackageDependencies.find(
        (d) => d.identity === 'swift-collections'
      );
      expect(collections).toBeDefined();
      expect(collections!.requirement).toEqual({
        kind: 'upToNextMajorVersion',
        version: '1.1.0',
        minimumVersion: '1.1.0',
      });
      expect(collections!.products).toEqual(['DequeModule', 'OrderedCollections']);
      expect(collections!.resolvedPin?.revision).toBe('94cf62b3ba8d4bed62680a282d4c25f9c63c2efb');
      expect(collections!.resolvedPin?.version).toBe('1.1.2');

      const algos = scan.swiftPackageDependencies.find((d) => d.identity === 'swift-algorithms');
      expect(algos!.requirement).toEqual({ kind: 'exactVersion', version: '1.2.0' });
      expect(algos!.products).toEqual(['Algorithms']);

      const idCols = scan.swiftPackageDependencies.find(
        (d) => d.identity === 'swift-identified-collections'
      );
      expect(idCols!.requirement).toEqual({ kind: 'branch', branch: 'main' });
      expect(idCols!.resolvedPin?.branch).toBe('main');

      // Generate ephemeral workspace under /tmp (cacheRoot)
      const prepared = prepareEphemeralSwiftWasmPackage(fixtureDir, { cacheRoot });
      expect(prepared.cacheDir.startsWith(cacheRoot)).toBe(true);
      expect(prepared.appLanguageMode).toBe('v5');
      expect(fs.existsSync(prepared.packageSwiftPath)).toBe(true);

      const manifest = prepared.packageSwiftContent;
      expect(manifest).toContain('.swiftLanguageMode(.v5)');
      expect(manifest).toContain(
        '.package(url: "https://github.com/apple/swift-collections.git", revision: "94cf62b3ba8d4bed62680a282d4c25f9c63c2efb")'
      );
      expect(manifest).toContain(
        '.package(url: "https://github.com/apple/swift-algorithms.git", revision: "f6919dfc309e7f1b56224378b11e28bab5bccc42")'
      );
      expect(manifest).toContain(
        '.package(url: "https://github.com/pointfreeco/swift-identified-collections.git", revision: "2f5ab6e091dd032b63dacbda052405756010dc3b")'
      );
      expect(manifest).toContain('.product(name: "OrderedCollections", package: "swift-collections")');
      expect(manifest).toContain('.product(name: "DequeModule", package: "swift-collections")');
      expect(manifest).toContain('.product(name: "Algorithms", package: "swift-algorithms")');
      expect(manifest).toContain(
        '.product(name: "IdentifiedCollections", package: "swift-identified-collections")'
      );
      expect(manifest).not.toContain('ignored-pkg');

      // Non-mutating invariant: scanned fixture repo has 0-line git diff & zero untracked files
      assertZeroGitDiff(fixtureDir);
    });
  });

  describe('Happy path (b): .xcodeproj/project.pbxproj + Package.resolved v3', () => {
    test('parses XCRemoteSwiftPackageReference, XCSwiftPackageProductDependency, and v3 pins; emits pinned ephemeral Package.swift with 0-line git diff', () => {
      const fixtureDir = makeTempDir('openpeach-t18-xcode-v3-');
      const cacheRoot = makeTempDir('openpeach-t18-cache-v3-');

      const xcodeprojDir = path.join(fixtureDir, 'SampleApp.xcodeproj');
      const resolvedDir = path.join(
        xcodeprojDir,
        'project.xcworkspace',
        'xcshareddata',
        'swiftpm'
      );
      fs.mkdirSync(resolvedDir, { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'SampleApp'), { recursive: true });

      fs.writeFileSync(
        path.join(fixtureDir, 'SampleApp/SampleApp.swift'),
        `import SwiftUI

@main
struct SampleApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        Text("Xcode App")
    }
}
`,
        'utf8'
      );

      fs.writeFileSync(
        path.join(xcodeprojDir, 'project.pbxproj'),
        `// !$*UTF8*$!
{
	archiveVersion = 1;
	objectVersion = 56;
	objects = {
/* Begin XCBuildConfiguration section */
		BC0001 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				SWIFT_VERSION = 5.0;
			};
			name = Debug;
		};
/* End XCBuildConfiguration section */

/* Begin XCRemoteSwiftPackageReference section */
		AA11223344556677889900AA /* XCRemoteSwiftPackageReference "swift-collections" */ = {
			isa = XCRemoteSwiftPackageReference;
			repositoryURL = "https://github.com/apple/swift-collections.git";
			requirement = {
				kind = upToNextMajorVersion;
				minimumVersion = 1.1.0;
			};
		};
		BB11223344556677889900BB /* XCRemoteSwiftPackageReference "swift-numerics" */ = {
			isa = XCRemoteSwiftPackageReference;
			repositoryURL = "https://github.com/apple/swift-numerics.git";
			requirement = {
				kind = exactVersion;
				version = 1.0.2;
			};
		};
/* End XCRemoteSwiftPackageReference section */

/* Begin XCSwiftPackageProductDependency section */
		CC11223344556677889900CC /* OrderedCollections */ = {
			isa = XCSwiftPackageProductDependency;
			package = AA11223344556677889900AA /* XCRemoteSwiftPackageReference "swift-collections" */;
			productName = OrderedCollections;
		};
		DD11223344556677889900DD /* RealModule */ = {
			isa = XCSwiftPackageProductDependency;
			package = BB11223344556677889900BB /* XCRemoteSwiftPackageReference "swift-numerics" */;
			productName = RealModule;
		};
/* End XCSwiftPackageProductDependency section */
	};
}
`,
        'utf8'
      );

      fs.writeFileSync(
        path.join(resolvedDir, 'Package.resolved'),
        JSON.stringify(
          {
            originHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            pins: [
              {
                identity: 'swift-collections',
                kind: 'remoteSourceControl',
                location: 'https://github.com/apple/swift-collections.git',
                state: {
                  revision: 'a902f1823a7ff3c9ab2fba0f992396b948eda307',
                  version: '1.1.4',
                },
              },
              {
                identity: 'swift-numerics',
                kind: 'remoteSourceControl',
                location: 'https://github.com/apple/swift-numerics.git',
                state: {
                  revision: '0a5bc04095a675662cf24757cc0640aa2204253b',
                  version: '1.0.2',
                },
              },
            ],
            version: 3,
          },
          null,
          2
        ),
        'utf8'
      );

      initCleanGitRepo(fixtureDir);

      const scan = scanSwiftUIProject(fixtureDir);
      expect(scan.projectType).toBe('xcodeproj');
      expect(scan.packageDiagnostics).toEqual([]);
      expect(scan.resolvedPins.length).toBe(2);
      expect(scan.resolvedPins[0]!.resolvedVersion).toBe(3);
      expect(scan.swiftPackageDependencies.length).toBe(2);

      const prepared = prepareEphemeralSwiftWasmPackage(fixtureDir, { cacheRoot });
      expect(prepared.appLanguageMode).toBe('v5');
      expect(prepared.resolvedExternalDependencies.emittedDependencies.length).toBe(2);

      const manifest = prepared.packageSwiftContent;
      expect(manifest).toContain(
        '.package(url: "https://github.com/apple/swift-collections.git", revision: "a902f1823a7ff3c9ab2fba0f992396b948eda307")'
      );
      expect(manifest).toContain(
        '.package(url: "https://github.com/apple/swift-numerics.git", revision: "0a5bc04095a675662cf24757cc0640aa2204253b")'
      );
      expect(manifest).toContain('.product(name: "OrderedCollections", package: "swift-collections")');
      expect(manifest).toContain('.product(name: "RealModule", package: "swift-numerics")');

      // Zero mutations in scanned Xcode fixture
      assertZeroGitDiff(fixtureDir);
    });
  });

  describe('Failure paths: unsupported macOS-only binary targets, Apple-only packages & malformed Package.resolved', () => {
    test('skips unsupported macOS-only binary target (Sparkle + .xcframework) & UIKit package, shims Charts, handles malformed Package.resolved cleanly with 0-line git diff', () => {
      const fixtureDir = makeTempDir('openpeach-t18-failure-');
      const cacheRoot = makeTempDir('openpeach-t18-cache-failure-');

      const xcodeprojDir = path.join(fixtureDir, 'BrokenDeps.xcodeproj');
      const resolvedDir = path.join(
        xcodeprojDir,
        'project.xcworkspace',
        'xcshareddata',
        'swiftpm'
      );
      fs.mkdirSync(resolvedDir, { recursive: true });
      fs.mkdirSync(path.join(fixtureDir, 'BrokenDeps'), { recursive: true });

      fs.writeFileSync(
        path.join(fixtureDir, 'BrokenDeps/App.swift'),
        `import SwiftUI

@main
struct BrokenDepsApp: App {
    var body: some Scene {
        WindowGroup {
            Text("Resilient")
        }
    }
}
`,
        'utf8'
      );

      fs.writeFileSync(
        path.join(xcodeprojDir, 'project.pbxproj'),
        `// !$*UTF8*$!
{
	objects = {
		F1111111 /* Sparkle.xcframework */ = {
			isa = PBXFileReference;
			lastKnownFileType = wrapper.xcframework;
			name = Sparkle.xcframework;
			path = Vendor/Sparkle.xcframework;
			sourceTree = "<group>";
		};
		P1111111 /* XCRemoteSwiftPackageReference "Sparkle" */ = {
			isa = XCRemoteSwiftPackageReference;
			repositoryURL = "https://github.com/sparkle-project/Sparkle.git";
			requirement = {
				kind = upToNextMajorVersion;
				minimumVersion = 2.6.0;
			};
		};
		P2222222 /* XCRemoteSwiftPackageReference "Alamofire" */ = {
			isa = XCRemoteSwiftPackageReference;
			repositoryURL = "https://github.com/Alamofire/Alamofire.git";
			requirement = {
				kind = upToNextMajorVersion;
				minimumVersion = 5.9.0;
			};
		};
		P3333333 /* XCRemoteSwiftPackageReference "swift-charts" */ = {
			isa = XCRemoteSwiftPackageReference;
			repositoryURL = "https://github.com/apple/swift-charts.git";
			requirement = {
				kind = upToNextMajorVersion;
				minimumVersion = 1.0.0;
			};
		};
		P4444444 /* XCRemoteSwiftPackageReference "swift-collections" */ = {
			isa = XCRemoteSwiftPackageReference;
			repositoryURL = "https://github.com/apple/swift-collections.git";
			requirement = {
				kind = upToNextMajorVersion;
				minimumVersion = 1.1.0;
			};
		};
		D1111111 /* Sparkle */ = {
			isa = XCSwiftPackageProductDependency;
			package = P1111111;
			productName = Sparkle;
		};
		D2222222 /* Alamofire */ = {
			isa = XCSwiftPackageProductDependency;
			package = P2222222;
			productName = Alamofire;
		};
		D3333333 /* Charts */ = {
			isa = XCSwiftPackageProductDependency;
			package = P3333333;
			productName = Charts;
		};
		D4444444 /* OrderedCollections */ = {
			isa = XCSwiftPackageProductDependency;
			package = P4444444;
			productName = OrderedCollections;
		};
	};
}
`,
        'utf8'
      );

      // Intentionally malformed JSON in Package.resolved
      fs.writeFileSync(
        path.join(resolvedDir, 'Package.resolved'),
        `{ "version": 2, "pins": [ { "identity": "swift-collections", CORRUPT_JSON`,
        'utf8'
      );

      initCleanGitRepo(fixtureDir);

      // Must not throw or crash!
      const scan = scanSwiftUIProject(fixtureDir);
      expect(scan.resolvedPins).toEqual([]);
      expect(
        scan.packageDiagnostics.some((d) => d.code === 'MALFORMED_PACKAGE_RESOLVED')
      ).toBe(true);
      expect(
        scan.packageDiagnostics.some((d) => d.code === 'UNSUPPORTED_BINARY_TARGET')
      ).toBe(true);

      const prepared = prepareEphemeralSwiftWasmPackage(fixtureDir, { cacheRoot });
      const resolved = prepared.resolvedExternalDependencies;

      // Diagnostics include malformed resolved, binary target, skipped Apple-only package, and shimmed Charts
      expect(resolved.diagnostics.some((d) => d.code === 'MALFORMED_PACKAGE_RESOLVED')).toBe(true);
      expect(resolved.diagnostics.some((d) => d.code === 'UNSUPPORTED_BINARY_TARGET')).toBe(true);
      expect(
        resolved.diagnostics.some(
          (d) => d.code === 'APPLE_ONLY_PACKAGE_SKIPPED' && d.packageIdentity === 'alamofire'
        )
      ).toBe(true);

      // Compatible package falls back cleanly to manifest requirement (`from: "1.1.0"`)
      expect(resolved.emittedDependencies.length).toBe(1);
      expect(resolved.emittedDependencies[0]!.identity).toBe('swift-collections');
      expect(resolved.emittedDependencies[0]!.pinningStrategy).toBe('manifest-requirement');

      const manifest = prepared.packageSwiftContent;
      expect(manifest).toContain(
        '.package(url: "https://github.com/apple/swift-collections.git", from: "1.1.0")'
      );
      expect(manifest).toContain('.product(name: "OrderedCollections", package: "swift-collections")');
      expect(manifest).not.toContain('Sparkle');
      expect(manifest).not.toContain('Alamofire');

      // If Charts SDK target exists in workspace, verify shim mapping
      if (prepared.discoveredTargets.some((t) => t.name === 'Charts')) {
        expect(resolved.shimmedDependencies.some((s) => s.shimTarget === 'Charts')).toBe(true);
        expect(
          resolved.diagnostics.some(
            (d) => d.code === 'APPLE_ONLY_PACKAGE_SHIMMED' && d.shimTarget === 'Charts'
          )
        ).toBe(true);
      }

      // Source repo strictly untouched
      assertZeroGitDiff(fixtureDir);
    });

    test('parsePackageSwiftDependencies flags .binaryTarget(...) as UNSUPPORTED_BINARY_TARGET', () => {
      const parsed = parsePackageSwiftDependencies(
        `// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "BinApp",
    targets: [
        .binaryTarget(name: "MacOnlyBinary", url: "https://example.com/MacOnlyBinary.xcframework.zip", checksum: "abc"),
    ]
)`,
        '/virtual/Package.swift'
      );
      expect(parsed.dependencies.length).toBe(1);
      expect(parsed.dependencies[0]!.isBinaryTarget).toBe(true);
      expect(parsed.diagnostics.some((d) => d.code === 'UNSUPPORTED_BINARY_TARGET')).toBe(true);
    });

    test('parsePackageResolved handles v1 pins and reports unsupported schema versions cleanly', () => {
      const v1 = parsePackageResolved(
        JSON.stringify({
          version: 1,
          object: {
            pins: [
              {
                package: 'SwiftCollections',
                repositoryURL: 'https://github.com/apple/swift-collections.git',
                state: { branch: null, revision: 'deadbeef', version: '1.0.4' },
              },
            ],
          },
        })
      );
      expect(v1.diagnostics).toEqual([]);
      expect(v1.pins.length).toBe(1);
      expect(v1.pins[0]!.identity).toBe('swift-collections');
      expect(v1.pins[0]!.resolvedVersion).toBe(1);

      const badVersion = parsePackageResolved(JSON.stringify({ version: 99, pins: [] }));
      expect(badVersion.pins).toEqual([]);
      expect(badVersion.diagnostics.some((d) => d.code === 'MALFORMED_PACKAGE_RESOLVED')).toBe(
        true
      );
    });

    test('refuses to write ephemeral Package.swift inside scanned project directory', () => {
      const fixtureDir = makeTempDir('openpeach-t18-guard-');
      fs.writeFileSync(
        path.join(fixtureDir, 'App.swift'),
        `import SwiftUI
@main struct GuardApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }`,
        'utf8'
      );

      expect(() =>
        prepareEphemeralSwiftWasmPackage(fixtureDir, {
          cacheRoot: path.join(fixtureDir, '.build'),
        })
      ).toThrow(/Refusing to write ephemeral SwiftWasm workspace inside scanned project directory/);
    });
  });

  describe('End-to-end SwiftWasm compilation with local external SwiftPM package dependency', () => {
    const hasSwiftWasmSdk = (() => {
      try {
        const proc = Bun.spawnSync(['swift', 'sdk', 'list'], { stdout: 'pipe', stderr: 'pipe' });
        return proc.exitCode === 0 && new TextDecoder().decode(proc.stdout).toLowerCase().includes('wasm');
      } catch {
        return false;
      }
    })();

    test.skipIf(!hasSwiftWasmSdk)('compiles a SwiftUI app importing a local SwiftPM library into a valid .wasm binary with 0-line git diff on both repos', () => {
      const sandbox = makeTempDir('openpeach-t18-e2e-');
      const helperPkgDir = path.join(sandbox, 'GreetingKit');
      const appDir = path.join(sandbox, 'MyApp');
      const cacheRoot = makeTempDir('openpeach-t18-e2e-cache-');

      // 1. Create a pure-Swift local package dependency (GreetingKit)
      fs.mkdirSync(path.join(helperPkgDir, 'Sources/GreetingKit'), { recursive: true });
      fs.writeFileSync(
        path.join(helperPkgDir, 'Package.swift'),
        `// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "GreetingKit",
    products: [
        .library(name: "GreetingKit", targets: ["GreetingKit"]),
    ],
    targets: [
        .target(name: "GreetingKit"),
    ]
)
`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(helperPkgDir, 'Sources/GreetingKit/GreetingKit.swift'),
        `public enum GreetingKit {
    public static func message(for name: String) -> String {
        "Hello from GreetingKit, \\(name)!"
    }
}
`,
        'utf8'
      );

      // 2. Create SwiftUI app depending on ../GreetingKit
      fs.mkdirSync(path.join(appDir, 'Sources/MyApp'), { recursive: true });
      fs.writeFileSync(
        path.join(appDir, 'Package.swift'),
        `// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MyApp",
    dependencies: [
        .package(path: "../GreetingKit"),
    ],
    targets: [
        .executableTarget(
            name: "MyApp",
            dependencies: [
                .product(name: "GreetingKit", package: "greetingkit"),
            ]
        ),
    ]
)
`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(appDir, 'Sources/MyApp/MyApp.swift'),
        `import SwiftUI
import GreetingKit

@main
struct MyApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        VStack {
            Text(GreetingKit.message(for: "OpenPeach"))
        }
    }
}
`,
        'utf8'
      );

      initCleanGitRepo(helperPkgDir);
      initCleanGitRepo(appDir);

      // 3. Compile via buildSwiftWasmProject into isolated /tmp cacheRoot
      const build = buildSwiftWasmProject(appDir, { cacheRoot });
      expect(build.wasmBytesSize).toBeGreaterThan(1024);
      expect(build.appLanguageMode).toBe('v5');
      expect(build.resolvedExternalDependencies.emittedDependencies.length).toBe(1);
      expect(build.resolvedExternalDependencies.emittedDependencies[0]!.identity).toBe(
        'greetingkit'
      );
      expect(build.packageDiagnostics).toEqual([]);

      // 4. Verify ZERO files created/modified in BOTH the app repo and the helper package repo
      assertZeroGitDiff(appDir);
      assertZeroGitDiff(helperPkgDir);
    }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
  });
});
