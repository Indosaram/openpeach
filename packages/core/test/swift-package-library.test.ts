import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanSwiftUIProject } from '../src/swiftui-project-scanner.ts';
import {
  buildSwiftWasmProjectAsync,
  computeProjectSwiftWasmContentHash,
  detectAppSwiftLanguageMode,
  OPENPEACH_SDK_PRODUCTS,
} from '../src/swiftwasm-builder.ts';
import { OPENPEACH_SDK_DEPENDENCY_GRAPH, SDK_APP_EXPORTS } from '../src/swiftwasm-shrink.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import type { SceneNodeInput } from '../src/scene.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-packages-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function writeFiles(files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
}

const manifest = (name: string): string => `// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "${name}", platforms: [.iOS(.v18), .macOS(.v15)],
  products: [.library(name: "${name}", targets: ["${name}"])], targets: [.target(name: "${name}")])
`;

const APP = `import Broken
import Looks
import Plain
import SwiftUI
import Voice

@main
struct PackagesApp: App {
    var body: some Scene { WindowGroup { Content() } }
}

struct Content: View {
    @State private var said = "waiting"

    var body: some View {
        VStack {
            Text(Plain.greeting)
            Badge(label: "badge", number: 16)
            Text(Broken().name ?? "no name")
            Text(said)
        }
        .onAppear {
            do { said = try Voice(model: .small).transcribe() } catch { said = "\\(error)" }
        }
    }
}
`;

function sceneTexts(node: SceneNodeInput | null): string[] {
  return node ? [...(node.text ? [node.text] : []), ...(node.children ?? []).flatMap(sceneTexts)] : [];
}

describe('Swift packages of an XcodeGen project', () => {
  test('are read with their requirement, products and traits when the app target links them', () => {
    writeFiles({
      'scan/App.swift': 'import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { Text("") } } }\n',
      'scan/project.yml': `
packages:
  Exact: { url: https://example.com/Exact.git, exactVersion: 1.2.3, traits: [] }
  Major: { github: owner/major, from: 2.0.0 }
  Unused: { url: https://example.com/Unused, branch: main }
targetTemplates:
  Base: { dependencies: [{ package: Exact }] }
targets:
  A:
    { type: application, platform: iOS, templates: [Base], sources: [App.swift], dependencies: [{ package: Major, products: [One, Two] }] }
`,
    });
    const { swiftPackageDependencies } = scanSwiftUIProject(path.join(root, 'scan'));
    expect(swiftPackageDependencies.map(({ identity, url, requirement, products, traits }) => ({ identity, url, requirement, products, traits }))).toEqual([
      { identity: 'exact', url: 'https://example.com/Exact.git', requirement: { kind: 'exactVersion', version: '1.2.3' }, products: ['Exact'], traits: [] },
      { identity: 'major', url: 'https://github.com/owner/major', requirement: { kind: 'upToNextMajorVersion', minimumVersion: '2.0.0' }, products: ['One', 'Two'], traits: undefined },
    ]);
  });

  test("don't hide the Swift version the project asks for", () => {
    const app = (version: string): string => `settings: { SWIFT_VERSION: "${version}" }
targets: { A: { type: application, platform: iOS, sources: [App.swift] } }
`;
    // Without a version, this looks like code from before Swift 6.
    const source = '@main struct A: App { static var count = 0; var body: some Scene { WindowGroup { Text("") } } }\n';
    writeFiles({ 'v6/App.swift': source, 'v6/project.yml': app('6.0'), 'v5/App.swift': source, 'v5/project.yml': app('5.9') });
    expect(detectAppSwiftLanguageMode(scanSwiftUIProject(path.join(root, 'v6')))).toBe('v6');
    expect(detectAppSwiftLanguageMode(scanSwiftUIProject(path.join(root, 'v5')))).toBe('v5');
  });

  test('make the app build again when one that lies next to it changes', () => {
    const shape = (name: string, targets: string, dependencies = ''): string => `// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "${name}", platforms: [.iOS(.v18), .macOS(.v15)],
  products: [.library(name: "${name}", targets: ["${name}"])], dependencies: [${dependencies}], targets: [${targets}])
`;
    writeFiles({
      'edited/App/App.swift': 'import Dial\nimport SwiftUI\nimport Words\n@main struct A: App { var body: some Scene { WindowGroup { Dial() } } }\n',
      'edited/App/project.yml': `
packages: { Dial: { path: ../Dial }, Words: { path: ../Words } }
targets:
  A: { type: application, platform: iOS, sources: [App.swift], dependencies: [{ package: Dial }, { package: Words }] }
`,
      'edited/Dial/Package.swift': shape('Dial', '.target(name: "Dial", dependencies: ["CDial"]), .target(name: "CDial")'),
      'edited/Dial/Sources/Dial/Dial.swift':
        'import CDial\nimport SwiftUI\npublic struct Dial: View { public init() {}; public var body: some View { Text("\\(dial())") } }\n',
      'edited/Dial/Sources/CDial/include/CDial.h': 'int dial(void);\n',
      'edited/Dial/Sources/CDial/dial.c': 'int dial(void) { return 1; }\n',
      'edited/Words/Package.swift': shape('Words', '.target(name: "Words")'),
      'edited/Words/Sources/Words/Words.swift': 'public let word = "one"\n',
      'edited/More/Package.swift': shape('More', '.target(name: "More")'),
      'edited/More/Sources/More/More.swift': 'import SwiftUI\npublic let more = Text("more")\n',
    });
    const hash = (): string =>
      computeProjectSwiftWasmContentHash(path.join(root, 'edited/App'), { cacheRoot: path.join(root, 'edited-cache') }).contentHash;
    const hashes = [hash()];
    expect(hash()).toBe(hashes[0]!);
    const edits: Array<Record<string, string>> = [
      { 'edited/Dial/Sources/CDial/dial.c': 'int dial(void) { return 2; }\n' },
      { 'edited/Words/Sources/Words/Words.swift': 'public let word = "two"\n' },
      {
        'edited/Words/Package.swift': shape('Words', '.target(name: "Words", dependencies: ["More"])', '.package(path: "../More")'),
        'edited/Words/Sources/Words/Words.swift': 'import More\nimport SwiftUI\npublic let word = more\n',
      },
    ];
    for (const edit of edits) {
      writeFiles(edit);
      hashes.push(hash());
    }
    expect(new Set(hashes).size).toBe(hashes.length);
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);

  test.skipIf(process.platform !== 'darwin')('are built by SwiftPM, with the app, or from their interface', async () => {
    writeFiles({
      'app/App/App.swift': APP,
      'app/project.yml': `
packages: { Plain: { path: ../Plain }, Looks: { path: ../Looks, traits: [Loud] }, Voice: { path: ../Voice }, Broken: { path: ../Broken } }
targets:
  PackagesApp:
    { type: application, platform: iOS, sources: [App], dependencies: [{ package: Plain }, { package: Looks }, { package: Voice }, { package: Broken }] }
`,
      'Plain/Package.swift': manifest('Plain'),
      'Plain/Sources/Plain/Plain.swift': 'import Foundation\npublic enum Plain { public static let greeting = "plain" }\n',
      'Looks/Package.swift': `// swift-tools-version: 6.1
import PackageDescription
let package = Package(name: "Looks", platforms: [.iOS(.v18), .macOS(.v15)],
  products: [.library(name: "Looks", targets: ["Looks"])],
  traits: ["Loud", "Quiet", .default(enabledTraits: ["Quiet"])],
  targets: [
    .target(name: "Looks", dependencies: [
      "CLooks",
      .target(name: "OnlyOnMac", condition: .when(platforms: [.macOS])),
      .target(name: "OnlyQuiet", condition: .when(traits: ["Quiet"])),
    ], swiftSettings: [.define("DEFINED"), .define("ON_MAC", .when(platforms: [.macOS]))]),
    .target(name: "CLooks", cSettings: [.define("LOOKS_STEP", to: "2")]),
    .target(name: "OnlyOnMac"),
    .target(name: "OnlyQuiet"),
  ], cxxLanguageStandard: .cxx17)
`,
      'Looks/Sources/OnlyOnMac/Mac.swift': 'import AppKit\n',
      'Looks/Sources/OnlyQuiet/Quiet.swift': 'import CoreAudio\n',
      'Looks/Sources/CLooks/include/CLooks.h':
        '#ifdef __cplusplus\nextern "C" {\n#endif\nint looks_task_step(void);\nint looks_twice(int number);\n#ifdef __cplusplus\n}\n#endif\n',
      'Looks/Sources/CLooks/task.c':
        '#include "CLooks.h"\n#include <mach/mach.h>\nint looks_task_step(void) { return mach_task_self() == MACH_PORT_NULL ? LOOKS_STEP : 0; }\n',
      'Looks/Sources/CLooks/twice.cpp':
        '#include "CLooks.h"\n#include <optional>\nint looks_twice(int number) { std::optional<int> value = number; return *value * 2; }\n',
      'Looks/Sources/Looks/Badge.swift': `import CLooks
import Darwin
import SwiftUI
#if canImport(OnlyOnMac)
import OnlyOnMac
#endif
public struct Badge: View {
  let label: String
  let number: Double
  public init(label: String, number: Double) { self.label = label; self.number = number }
  // Without the module's name this would call itself.
  func sqrt(_ number: Double) -> Double { Darwin.sqrt(number) }
  public var body: some View {
    #if Loud && !Quiet && DEFINED && !ON_MAC
    Text("\\(label)! \\(sqrt(number)) \\(looks_task_step()) \\(looks_twice(4))")
    #else
    Text(label)
    #endif
  }
}
`,
      // CoreAudio is neither in the wasm toolchain nor in OpenPeachSDK.
      'Voice/Package.swift': manifest('Voice'),
      'Voice/Sources/Voice/Voice.swift':
        'import CoreAudio\npublic struct Voice {\n  public enum Model: String, Sendable { case small }\n  public let model: Model\n  public init(model: Model) { self.model = model }\n  public func transcribe() throws -> String { "\\(AudioTimeStamp().mSampleTime)" }\n}\n',
      // Its imports are all there, but what it uses from them isn't.
      'Broken/Package.swift': manifest('Broken'),
      'Broken/Sources/Broken/Broken.swift':
        'import Foundation\npublic struct Broken {\n  public init() {}\n  public var name: String? { NSStringFromClass(NSFileCoordinator.self) }\n}\n',
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await buildSwiftWasmProjectAsync(path.join(root, 'app'), { cacheRoot: path.join(root, 'cache') });
      const warnings = result.packageDiagnostics.filter(({ code }) => code === 'PACKAGE_INTERFACE_ONLY');
      expect(warnings.map(({ packageIdentity }) => packageIdentity)).toEqual(['broken', 'voice']);
      expect(warnings[0]!.message).toContain('Broken.swift:4');
      expect(warnings[1]!.message).toContain("it needs CoreAudio, which wasm doesn't have");
      expect(warn.mock.calls.flat().join('\n')).toContain(warnings[0]!.message);
      expect([...new Bun.Glob('{app,Plain,Looks,Voice,Broken}/**/.build').scanSync({ cwd: root, dot: true, onlyFiles: false })]).toEqual([]);

      const app = await instantiateSwiftWasmApp({ wasmBytes: await Bun.file(result.wasmPath).bytes() });
      app.runLoopTick();
      app.runLoopTick();
      expect(sceneTexts(app.getCommitScene())).toEqual([
        'plain',
        'badge! 4.0 2 8',
        'no name',
        "Voice isn't available: it needs CoreAudio, which wasm doesn't have",
      ]);
    } finally {
      warn.mockRestore();
    }
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
});

test("every entry point of the SDK is exported", () => {
  const sources = path.join(import.meta.dir, '../../../swift/OpenPeachSDK/Sources');
  const entryPoints = new Set<string>();
  for (const file of new Bun.Glob('**/*.swift').scanSync(sources)) {
    const source = fs.readFileSync(path.join(sources, file), 'utf8');
    for (const [, name] of source.matchAll(/@_cdecl\("(op_\w+)"\)/g)) entryPoints.add(name!);
  }
  expect([...entryPoints].sort()).toEqual([...SDK_APP_EXPORTS].sort());
});

test("the SDK's products and their dependencies are those of its manifest", () => {
  const swift = path.join(os.homedir(), '.swiftly/bin/swift');
  const sdkDir = path.join(import.meta.dir, '../../../swift/OpenPeachSDK');
  const { stdout } = Bun.spawnSync([swift, 'package', '--package-path', sdkDir, 'dump-package'], { stderr: 'ignore' });
  const { products, targets } = JSON.parse(stdout.toString()) as {
    products: Array<{ name: string }>;
    targets: Array<{ name: string; dependencies: Array<Record<string, [string]>> }>;
  };
  const names = products.map(({ name }) => name);
  expect<readonly string[]>(OPENPEACH_SDK_PRODUCTS).toEqual(names);
  const graph = names.map((name) => {
    const dependencies = targets.find((target) => target.name === name)!.dependencies.map((one) => Object.values(one)[0]![0]);
    return [name, dependencies.filter((dependency) => names.includes(dependency)).sort()];
  });
  const known = Object.entries(OPENPEACH_SDK_DEPENDENCY_GRAPH).map(([name, dependencies]) => [name, [...dependencies].sort()]);
  expect(known).toEqual(graph);
});
