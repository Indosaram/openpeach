import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createCModuleImports,
  createFrameSplitter,
  readChunks,
  type CModuleLaunch,
  type CModuleTransport,
} from '../src/c-module-bridge.ts';
import { discoverCModules, type ScannedCModules } from '../src/c-module-discovery.ts';
import { arrayLengthProbe, parseCHeaderInterface } from '../src/c-module-header.ts';
import { CModuleHost, handleCModuleRequest } from '../src/c-module-host.ts';
import { C_FRAME, CFrameReader, CFrameWriter, type CModuleInterface } from '../src/c-module-interface.ts';
import {
  CModuleBuildError,
  prepareCModulesAsync,
  type PreparedCModules,
  type PrepareCModulesInput,
} from '../src/c-module-library.ts';
import { scanSwiftUIProject } from '../src/swiftui-project-scanner.ts';
import { resolveWasmLdBinary } from '../src/swiftwasm-shrink.ts';
import { expandBuildSetting, parsePbxprojTargets, parseXcodeGenTargets } from '../src/xcode-targets.ts';
import { launchDirectly, run, rustForWasi, sdkPaths, swiftcExec, toolsDir } from './c-module-testing.ts';

const FIXTURE_DIR = path.join(import.meta.dir, 'fixtures/c-module-app');
const PROJECT_DIR = path.join(FIXTURE_DIR, 'ios');
const BRIDGE_DIR = path.join(PROJECT_DIR, 'Bridge');
/** A cold cargo build and three clang runs; they take seconds unless the machine is overloaded. */
const BUILD_TIMEOUT_MS = 300_000;

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c-modules-'));
afterAll(() => fs.rmSync(workDir, { recursive: true, force: true }));

function interfaceOf(header: string): CModuleInterface {
  const dir = fs.mkdtempSync(path.join(workDir, 'header-'));
  const file = path.join(dir, 'probe.h');
  fs.writeFileSync(file, header);
  const ast = run([
    path.join(toolsDir, 'clang'), '--target=wasm32-unknown-wasip1', `--sysroot=${sdkPaths.sdkRootPath}`,
    '-x', 'c', '-fsyntax-only', '-Xclang', '-ast-dump=json', file,
  ]);
  return parseCHeaderInterface(ast, [dir]).module;
}

describe('finding C modules in a project', () => {
  test('reads the include path, module map and library names of an XcodeGen project', () => {
    const { cModules, primaryTargetName } = scanSwiftUIProject(PROJECT_DIR);
    expect(primaryTargetName).toBe('TallyApp');
    expect(cModules).toEqual({
      modules: [
        {
          name: 'TallyCore',
          moduleMapPath: path.join(BRIDGE_DIR, 'module.modulemap'),
          headers: [path.join(BRIDGE_DIR, 'tally.h')],
        },
      ],
      includeDirs: [BRIDGE_DIR],
      libraries: ['tally', 'c++'],
      builtLibraries: {},
    });
  });

  test('a changed header changes the project hash', () => {
    const copy = path.join(workDir, 'changed-header');
    fs.cpSync(PROJECT_DIR, copy, { recursive: true });
    const before = scanSwiftUIProject(copy).sourceSha256;
    fs.appendFileSync(path.join(copy, 'Bridge/tally.h'), 'void tally_reset(Tally *tally);\n');
    expect(scanSwiftUIProject(copy).sourceSha256).not.toBe(before);
  });

  test('reads list, quoted and inherited settings of an Xcode project', () => {
    const { primaryAppTarget } = parsePbxprojTargets(
      `{ objects = {
        P1 = { isa = PBXProject; buildConfigurationList = L1; };
        L1 = { isa = XCConfigurationList; buildConfigurations = (C0, C1); };
        C0 = { isa = XCBuildConfiguration; name = Release; buildSettings = { HEADER_SEARCH_PATHS = release; }; };
        C1 = { isa = XCBuildConfiguration; name = Debug; buildSettings = {
          CORE_DIR = "$(SRCROOT)/../core";
          HEADER_SEARCH_PATHS = "$(CORE_DIR)/include";
          "HEADER_SEARCH_PATHS[sdk=macosx*]" = mac;
        }; };
        T1 = { isa = PBXNativeTarget; name = App; productType = "com.apple.product-type.application"; buildConfigurationList = L2; buildPhases = (); };
        L2 = { isa = XCConfigurationList; buildConfigurations = (C2); };
        C2 = { isa = XCBuildConfiguration; name = Debug; buildSettings = {
          HEADER_SEARCH_PATHS = ( "$(inherited)", "\\"$(PROJECT_DIR)/With Space\\"", "$(UNKNOWN)/x", );
          OTHER_LDFLAGS = "-lcore -framework Metal";
        }; };
      }; }`,
      '/repo/ios'
    );
    const settings = primaryAppTarget!.buildSettings;
    expect(expandBuildSetting(settings, 'HEADER_SEARCH_PATHS', '/repo/ios', {})).toEqual([
      '/repo/ios/../core/include',
      '/repo/ios/With Space',
    ]);
    expect(expandBuildSetting(settings, 'OTHER_LDFLAGS', '/repo/ios', {})).toEqual(['-lcore', '-framework', 'Metal']);
  });

  test('reads .xcconfig files, settings for the simulator and libraries linked by file', () => {
    const root = fs.mkdtempSync(path.join(workDir, 'xcconfig-'));
    const write = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    };
    write('Config/Shared.xcconfig', 'CORE = $(SRCROOT)/core // shared\nOTHER_LDFLAGS = -lshared\n');
    write(
      'Config/App.xcconfig',
      '#include "Shared.xcconfig"\n#include? "Mine.xcconfig"\nHEADER_SEARCH_PATHS = $(CORE)/include\nOTHER_LDFLAGS = $(inherited) -lapp;\n'
    );
    const settings = {
      OTHER_LDFLAGS: '$(inherited) "$(CORE)/$(PLATFORM_NAME)/libcore.a"',
      'OTHER_LDFLAGS[sdk=iphonesimulator*]': '$(inherited) -lsimulator',
      'OTHER_LDFLAGS[sdk=iphoneos*]': '-ldevice',
      'OTHER_LDFLAGS[sdk=iphonesimulator*][arch=x86_64]': '-lintel',
    };
    const pbx = parsePbxprojTargets(
      `{ objects = {
        T1 = { isa = PBXNativeTarget; name = App; productType = "com.apple.product-type.application"; buildConfigurationList = L1; buildPhases = (B1); };
        L1 = { isa = XCConfigurationList; buildConfigurations = (C1); };
        C1 = { isa = XCBuildConfiguration; name = Debug; baseConfigurationReference = F1; buildSettings = {
          ${Object.entries(settings).map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)};`).join('\n')}
        }; };
        G1 = { isa = PBXGroup; children = (F1); path = Config; sourceTree = "<group>"; };
        F1 = { isa = PBXFileReference; path = App.xcconfig; sourceTree = "<group>"; };
        F2 = { isa = PBXFileReference; path = lib/libmine.a; sourceTree = SOURCE_ROOT; };
        B1 = { isa = PBXFrameworksBuildPhase; files = (B2); };
        B2 = { isa = PBXBuildFile; fileRef = F2; };
      }; }`,
      root
    );
    const yml = parseXcodeGenTargets(
      JSON.stringify({
        targets: {
          App: {
            type: 'application',
            platform: 'iOS',
            configFiles: { Debug: 'Config/App.xcconfig' },
            settings,
            dependencies: [{ framework: 'lib/libmine.a' }],
          },
        },
      }),
      root
    );
    for (const { primaryAppTarget } of [pbx, yml]) {
      const { buildSettings, linkedFiles } = primaryAppTarget!;
      expect(expandBuildSetting(buildSettings, 'HEADER_SEARCH_PATHS', root, {})).toEqual([path.join(root, 'core/include')]);
      expect(expandBuildSetting(buildSettings, 'OTHER_LDFLAGS', root, {})).toEqual([
        '-lshared',
        '-lapp',
        path.join(root, 'core/iphonesimulator/libcore.a'),
        '-lsimulator',
      ]);
      expect(linkedFiles).toEqual([path.join(root, 'lib/libmine.a')]);
    }
  });

  test('finds the module of an XCFramework, and what it has built for this computer', () => {
    const root = fs.mkdtempSync(path.join(workDir, 'xcframework-'));
    const framework = path.join(root, 'Core.xcframework');
    const macSlice = process.arch === 'arm64' ? 'macos-arm64' : 'macos-arm64_x86_64';
    for (const slice of ['ios-arm64', 'ios-arm64_x86_64-simulator', macSlice]) {
      fs.mkdirSync(path.join(framework, slice, 'Headers'), { recursive: true });
      fs.writeFileSync(path.join(framework, slice, 'libcore.a'), '');
      fs.writeFileSync(path.join(framework, slice, 'Headers/module.modulemap'), 'module Core { header "core.h" }');
    }
    const source = path.join(root, 'main.swift');
    fs.writeFileSync(source, '@_implementationOnly import Core\n');
    const settings = { OTHER_LDFLAGS: ['$(BUILT_PRODUCTS_DIR)/libother.a'] };
    expect(discoverCModules(settings, root, [source], {}, [framework, path.join(root, 'libmine.a')])).toMatchObject({
      modules: [{ name: 'Core', headers: [path.join(framework, 'ios-arm64/Headers/core.h')] }],
      includeDirs: [path.join(framework, 'ios-arm64/Headers')],
      libraries: ['other', 'mine', 'core'],
      builtLibraries: process.platform === 'darwin' ? { core: path.join(framework, macSlice, 'libcore.a') } : {},
    });
  });

  test('puts an XcodeGen target on top of its templates and setting groups', () => {
    const { targets, primaryAppTarget } = parseXcodeGenTargets(
      `
settingGroups:
  core: { OTHER_LDFLAGS: [-lcore], LIB: group }
settings: { SWIFT_INCLUDE_PATHS: Shared, OTHER_LDFLAGS: -lproject }
targetTemplates:
  Base: { type: application, platform: iOS, settings: { groups: [core], base: { LIB: a } } }
targets:
  Mac: { type: application, platform: macOS }
  App:
    templates: [Base]
    settings: { base: { LIB: b, SWIFT_INCLUDE_PATHS: $(inherited) Own }, configs: { Debug: { FLAG: 1 } } }
  Push: { type: app-extension, platform: iOS, settings: { SWIFT_INCLUDE_PATHS: "" } }
`,
      '/repo'
    );
    expect(primaryAppTarget!.name).toBe('App');
    expect(primaryAppTarget!.buildSettings).toEqual({
      SWIFT_ACTIVE_COMPILATION_CONDITIONS: ['DEBUG'],
      SWIFT_INCLUDE_PATHS: ['Shared', 'Own'],
      OTHER_LDFLAGS: ['-lcore'],
      LIB: ['b'],
      FLAG: ['1'],
    });
    expect(targets.map((target) => target.kind)).toEqual(['macos-app', 'ios-app', 'app-extension']);
    expect(targets[2]!.buildSettings.SWIFT_INCLUDE_PATHS).toEqual([]);
  });

  test('searches below a path that ends in /** and leaves out modules nobody imports', () => {
    const root = fs.mkdtempSync(path.join(workDir, 'search-'));
    fs.mkdirSync(path.join(root, 'vendor/deep'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'vendor/deep/module.modulemap'),
      'module Used { umbrella "." link "used" }\nmodule Unused { header "u.h" }\n'
    );
    fs.writeFileSync(path.join(root, 'vendor/deep/a.h'), '');
    fs.writeFileSync(path.join(root, 'main.swift'), 'import Used\n');
    const settings = { HEADER_SEARCH_PATHS: ['$(SRCROOT)/vendor/**'] };
    const found = discoverCModules(settings, root, [path.join(root, 'main.swift')], {});
    expect(found?.modules.map((module) => module.name)).toEqual(['Used']);
    expect(found?.modules[0]!.headers).toEqual([path.join(root, 'vendor/deep/a.h')]);
    expect(found?.libraries).toEqual(['used']);
  });
});

describe('deriving the interface from a header', () => {
  test('tells text, counted buffers, single values, handles and contexts apart', () => {
    const { functions, records } = interfaceOf(`
      #include <stddef.h>
      #include <stdint.h>
      typedef struct Box Box;
      struct Point { uint8_t tag; double x; const char *name; };
      void all(Box *box, const char *text, const void *bytes, size_t length, const uint16_t *words, int word_count,
               size_t *used_length, const struct Point *point, void (*done)(void *context), void *context);
      void *bare(void *box);
    `);
    expect(functions[0]).toEqual({
      name: 'all',
      params: [
        { kind: 'handle', type: 'Box' },
        { kind: 'text' },
        { kind: 'array', element: 'u8', countIndex: 3, writable: false },
        { kind: 'scalar', scalar: 'ulong' },
        { kind: 'array', element: 'u16', countIndex: 5, writable: false },
        { kind: 'scalar', scalar: 'i32' },
        { kind: 'inout', scalar: 'ulong' },
        { kind: 'record', record: 0 },
        { kind: 'callback', callback: 0 },
        { kind: 'context' },
      ],
      result: { kind: 'void' },
    });
    expect(functions[1]).toEqual({ name: 'bare', params: [{ kind: 'handle', type: 'void' }], result: { kind: 'handle', type: 'void' } });
    // wasm32 C ABI: the double starts at 8, and the size is a multiple of its alignment.
    expect(records[0]!.size).toBe(24);
    expect(records[0]!.fields.map((field) => field.offset)).toEqual([0, 8, 16]);
  });

  test('reports what a header leaves open instead of guessing', () => {
    const { functions } = interfaceOf(`
      typedef struct { int x : 3; } Bits;
      void variadic(const char *format, ...);
      void endless(const int *values);
      void bits(const Bits *bits);
      void bits_again(const Bits *bits);
      typedef struct { int x; } Pair;
      Pair by_value(void);
      static inline int helper(void) { return 1; }
    `);
    expect(functions.map((fn) => [fn.name, 'unsupported' in fn])).toEqual([
      ['variadic', true],
      ['endless', true],
      ['bits', true],
      ['bits_again', true],
      ['by_value', true],
    ]);
  });

  test('preserves exact Unsupported errors when memoized types recur', () => {
    const { functions } = interfaceOf(`
      #include <stdint.h>
      enum __attribute__((packed)) PackedKind { PackedA = 1, PackedB = 2 };
      uintptr_t addr_one(uintptr_t a);
      uintptr_t addr_two(uintptr_t b);
      intptr_t signed_addr_one(intptr_t a);
      intptr_t signed_addr_two(intptr_t b);
      void packed_one(enum PackedKind k);
      void packed_two(enum PackedKind k);
    `);
    expect(functions).toEqual([
      { name: 'addr_one', unsupported: 'uses "uintptr_t", an address with 64 bits in the library and 32 in the app' },
      { name: 'addr_two', unsupported: 'uses "uintptr_t", an address with 64 bits in the library and 32 in the app' },
      { name: 'signed_addr_one', unsupported: 'uses "intptr_t", an address with 64 bits in the library and 32 in the app' },
      { name: 'signed_addr_two', unsupported: 'uses "intptr_t", an address with 64 bits in the library and 32 in the app' },
      { name: 'packed_one', unsupported: 'PackedKind has its own packing' },
      { name: 'packed_two', unsupported: 'PackedKind has its own packing' },
    ]);
  });

  test('caches each header file once across multi-file bracket params and arrayLengthProbe + parseCHeaderInterface', () => {
    const dir = fs.mkdtempSync(path.join(workDir, 'multi-header-'));
    const bHeader = path.join(dir, 'b.h');
    const aHeader = path.join(dir, 'a.h');
    const driver = path.join(dir, 'driver.c');
    fs.writeFileSync(
      bHeader,
      `#pragma once
#include <stddef.h>
#include <stdint.h>
#define B_KEY_LEN (8 + 8)
void b_key(uint8_t key[B_KEY_LEN]);
void b_split(int32_t parts, int32_t shares[parts]);
int32_t b_sum(const int32_t *values, size_t count);
`
    );
    fs.writeFileSync(
      aHeader,
      `#pragma once
#include "b.h"
#define A_TAG_LEN 12
void a_tag(const uint8_t tag[static A_TAG_LEN]);
void a_copy(size_t n, uint8_t out[n], const uint8_t in[n]);
`
    );
    const baseSource = `#include ${JSON.stringify(aHeader)}\n`;
    fs.writeFileSync(driver, baseSource);
    const dumpAst = (): string =>
      run([
        path.join(toolsDir, 'clang'),
        '--target=wasm32-unknown-wasip1',
        `--sysroot=${sdkPaths.sdkRootPath}`,
        '-I',
        dir,
        '-fsyntax-only',
        '-Xclang',
        '-ast-dump=json',
        driver,
      ]);

    const initialAst = dumpAst();
    const sharedCache = new Map<string, Buffer>();
    const readSpy = spyOn(fs, 'readFileSync');
    try {
      const probe = arrayLengthProbe(initialAst, [dir], sharedCache);
      expect(probe).toContain('B_KEY_LEN');
      expect(probe).toContain('A_TAG_LEN');

      fs.writeFileSync(driver, baseSource + probe);
      const probedAst = dumpAst();
      const { module } = parseCHeaderInterface(probedAst, [dir], () => true, sharedCache);

      const headerReads = readSpy.mock.calls.map(([target]) => String(target)).filter((target) => target.startsWith(dir));
      expect(headerReads.filter((target) => target === aHeader)).toHaveLength(1);
      expect(headerReads.filter((target) => target === bHeader)).toHaveLength(1);

      expect(module.functions).toEqual([
        { name: 'b_key', params: [{ kind: 'array', element: 'u8', length: 16, writable: true }], result: { kind: 'void' } },
        {
          name: 'b_split',
          params: [
            { kind: 'scalar', scalar: 'i32' },
            { kind: 'array', element: 'i32', countIndex: 0, writable: true },
          ],
          result: { kind: 'void' },
        },
        {
          name: 'b_sum',
          params: [
            { kind: 'array', element: 'i32', countIndex: 1, writable: false },
            { kind: 'scalar', scalar: 'ulong' },
          ],
          result: { kind: 'scalar', scalar: 'i32' },
        },
        { name: 'a_tag', params: [{ kind: 'array', element: 'u8', length: 12, writable: false }], result: { kind: 'void' } },
        {
          name: 'a_copy',
          params: [
            { kind: 'scalar', scalar: 'ulong' },
            { kind: 'array', element: 'u8', countIndex: 0, writable: true },
            { kind: 'array', element: 'u8', countIndex: 0, writable: false },
          ],
          result: { kind: 'void' },
        },
      ]);
    } finally {
      readSpy.mockRestore();
    }
  });

  test('reads a 600-function ~400 KB header from disk only once per unique file', () => {
    const dir = fs.mkdtempSync(path.join(workDir, 'large-header-'));
    const headerPath = path.join(dir, 'big.h');
    const pad = `/* ${'x'.repeat(560)} */\n`;
    const lines = [
      '#pragma once',
      '#include <stddef.h>',
      '#include <stdint.h>',
      '#define BIG_KEY_BYTES 32',
      'typedef struct BigCtx BigCtx;',
    ];
    for (let i = 0; i < 600; i += 1) {
      lines.push(pad);
      if (i % 60 === 0) {
        lines.push(`void big_key_${i}(uint8_t key[BIG_KEY_BYTES]);`);
      } else if (i % 60 === 1) {
        lines.push(`uintptr_t big_addr_${i}(const BigCtx *ctx);`);
      } else if (i % 60 === 2) {
        lines.push(`void big_vla_${i}(size_t count, int32_t out[count]);`);
      } else {
        lines.push(`int32_t big_fn_${i}(BigCtx *ctx, const uint8_t *bytes, size_t len);`);
      }
    }
    const headerText = lines.join('\n') + '\n';
    expect(Buffer.byteLength(headerText, 'utf8')).toBeGreaterThan(380_000);
    fs.writeFileSync(headerPath, headerText);

    const ast = run([
      path.join(toolsDir, 'clang'),
      '--target=wasm32-unknown-wasip1',
      `--sysroot=${sdkPaths.sdkRootPath}`,
      '-x',
      'c',
      '-fsyntax-only',
      '-Xclang',
      '-ast-dump=json',
      headerPath,
    ]);

    const readSpy = spyOn(fs, 'readFileSync');
    try {
      const { module } = parseCHeaderInterface(ast, [dir]);
      const reads = readSpy.mock.calls.filter(([target]) => String(target) === headerPath);
      expect(reads).toHaveLength(1);
      expect(module.functions).toHaveLength(600);
      expect(module.functions[1]).toEqual({
        name: 'big_addr_1',
        unsupported: 'uses "uintptr_t", an address with 64 bits in the library and 32 in the app',
      });
      expect(module.functions[61]).toEqual({
        name: 'big_addr_61',
        unsupported: 'uses "uintptr_t", an address with 64 bits in the library and 32 in the app',
      });
      expect(module.functions[2]).toEqual({
        name: 'big_vla_2',
        params: [
          { kind: 'scalar', scalar: 'ulong' },
          { kind: 'array', element: 'i32', countIndex: 0, writable: true },
        ],
        result: { kind: 'void' },
      });
      expect(module.functions[3]).toEqual({
        name: 'big_fn_3',
        params: [
          { kind: 'handle', type: 'BigCtx' },
          { kind: 'array', element: 'u8', countIndex: 2, writable: false },
          { kind: 'scalar', scalar: 'ulong' },
        ],
        result: { kind: 'scalar', scalar: 'i32' },
      });

      readSpy.mockClear();
      const sharedCache = new Map<string, Buffer>();
      const probe = arrayLengthProbe(ast, [dir], sharedCache);
      expect(probe).toBe('typedef char openpeach_length_0[(BIG_KEY_BYTES)];\n');
      parseCHeaderInterface(ast, [dir], () => true, sharedCache);
      const sharedReads = readSpy.mock.calls.filter(([target]) => String(target) === headerPath);
      expect(sharedReads).toHaveLength(1);
    } finally {
      readSpy.mockRestore();
    }
  });
});

describe('calling a hosted library', () => {
  let prepared: PreparedCModules;
  let guest: WebAssembly.Module;
  let input: PrepareCModulesInput;

  beforeAll(async () => {
    const cModules = scanSwiftUIProject(PROJECT_DIR).cModules as ScannedCModules;
    input = {
      cModules,
      projectDir: PROJECT_DIR,
      workDir: path.join(workDir, 'libraries'),
      swiftcExec,
      wasiSysroot: sdkPaths.sdkRootPath,
      mode: 'host',
    };
    prepared = await prepareCModulesAsync(input);

    const object = path.join(workDir, 'guest.o');
    const wasm = path.join(workDir, 'guest.wasm');
    run([
      path.join(toolsDir, 'clang'), '--target=wasm32-unknown-wasip1', `--sysroot=${sdkPaths.sdkRootPath}`,
      '-O1', '-c', path.join(FIXTURE_DIR, 'guest.c'), '-o', object,
    ]);
    run([
      resolveWasmLdBinary()!, '--no-entry', '--export-dynamic', object, ...prepared.linkerArguments,
      `-L${sdkPaths.sdkRootPath}/lib/wasm32-wasip1`, '-lc', sdkPaths.builtinsLibPath,
      ...['start', 'heard', 'judged', 'describe', 'describe_later', 'judge', 'range', 'scale', 'name', 'free_foreign_name'].map(
        (name) => `--export=guest_${name}`
      ),
      '-o', wasm,
    ]);
    guest = await WebAssembly.compile(await Bun.file(wasm).bytes());
  }, BUILD_TIMEOUT_MS);

  test('copies every kind of value both ways and keeps the order of calls and callbacks', async () => {
    const library = launchDirectly(prepared.hosted!.program, workDir);
    const posted = Promise.withResolvers<void>();
    let postedCount = 0;
    const exports = await instantiateGuest(guest, prepared.hosted!.interface, library.transport, () => {
      postedCount += 1;
      if (postedCount === 2) posted.resolve();
    });
    const heard = (): string => readText(exports, exports.guest_heard!() as number);
    try {
      // 2147483647 + 3 - 7 + 2 needs the 64-bit result.
      expect(exports.guest_start!()).toBe(2147483645n);
      expect(exports.guest_describe!()).toBe('[2147483645 at caf\u00e9]'.length + 1);
      expect(heard()).toBe('[2147483645 at caf\u00e9]');
      expect(exports.guest_range!()).toBe(1);
      expect(exports.guest_scale!()).toBe(296);

      expect(exports.guest_judge!()).toBe(Math.trunc(2147483645 / 4 / -10));
      const memory = (exports.memory as unknown as WebAssembly.Memory).buffer;
      expect([...new Int32Array(memory, exports.guest_judged!() as number, 4)]).toEqual([4, 2, 0, 'numbers'.length]);

      exports.guest_name!();
      expect(heard()).toBe('tally of 2147483646');
      expect(() => exports.guest_free_foreign_name!()).toThrow("its library didn't return");

      exports.guest_describe_later!();
      // The library's thread runs at any time from here, so its callbacks may already have come with the answer.
      const both = '<first 2147483646 \u2713]<second 2147483646 \u2713]';
      expect(both).toStartWith(heard());
      library.deliverPosted(2);
      await posted.promise;
      expect(heard()).toBe(both);
    } finally {
      library.close();
    }
  });

  test('serves launches over HTTP behind the server\'s own checks', async () => {
    const host = new CModuleHost(() => prepared.hosted!.program);
    using server = Bun.serve({
      port: 0,
      fetch: async (req, server) =>
        (await handleCModuleRequest(req, { timeout: (request, seconds) => server.timeout(request, seconds) }, host, (request) =>
          request.headers.get('origin') === 'http://elsewhere.example' ? new Response('no', { status: 403 }) : null
        )) ?? new Response('not mine', { status: 404 }),
    });
    const post = (action: string, init: RequestInit = {}): Promise<Response> =>
      fetch(new URL(`/api/c-modules/${action}`, server.url), { method: 'POST', ...init });
    try {
      expect((await post('open', { headers: { Origin: 'http://elsewhere.example' } })).status).toBe(403);
      expect((await post('open', { method: 'GET' })).status).toBe(405);
      expect((await post('exchange?launch=unknown')).status).toBe(410);

      const stream = (await post('open')).body!;
      const { launch, homeDirectory, ended } = await readLaunch(stream);
      expect(homeDirectory).toBe(prepared.hosted!.program.containerDir);
      const call = new CFrameWriter();
      call.integer(C_FRAME.call);
      call.integer(prepared.hosted!.interface.functions.findIndex((fn) => fn.name === 'tally_scale'));
      call.data(new Uint8Array(new Float32Array([1.5]).buffer));
      call.integer(1);
      call.float(4);
      const answer = new CFrameReader(await (await post(`exchange?launch=${launch}`, { body: call.finish() })).bytes());
      expect([answer.integer(), answer.integer()]).toEqual([BigInt(C_FRAME.result), 0n]);
      expect(new Float32Array(answer.data()!.slice().buffer)[0]).toBe(6);

      host.close();
      await ended;
      expect((await post(`exchange?launch=${launch}`)).status).toBe(410);
    } finally {
      host.close();
    }
  });

  test('says how the process ended when a call takes it down', async () => {
    const host = new CModuleHost(() => prepared.hosted!.program);
    const { launch } = await readLaunch(host.open());
    const nonsense = new CFrameWriter();
    nonsense.integer(C_FRAME.call);
    nonsense.integer(9999);
    await expect(host.exchange(launch, nonsense.finish())).rejects.toThrow('an unknown call arrived');
  });

  test('refuses to link a library that does not compile for wasm when asked to', async () => {
    const broken = path.join(workDir, 'broken');
    fs.cpSync(FIXTURE_DIR, broken, { recursive: true });
    fs.appendFileSync(path.join(broken, 'rust/lib.rs'), '#[cfg(target_arch = "wasm32")]\ncompile_error!("not here");\n');
    const project = path.join(broken, 'ios');
    const shared = { ...input, projectDir: project, workDir: path.join(broken, 'work') };
    await expect(prepareCModulesAsync({ ...shared, mode: 'wasm' })).rejects.toThrow(CModuleBuildError);
    const { libraries } = await prepareCModulesAsync({ ...shared, mode: 'auto' });
    expect(libraries).toEqual([{ name: 'tally', route: 'host' }]);
  }, BUILD_TIMEOUT_MS);

  test.skipIf(!rustForWasi)('decides again when the library changes, and hosts one that starts threads', async () => {
    const changing = path.join(workDir, 'changing');
    fs.cpSync(FIXTURE_DIR, changing, { recursive: true });
    const source = path.join(changing, 'rust/lib.rs');
    const original = fs.readFileSync(source, 'utf8');
    const routeOf = async (rust: string): Promise<string> => {
      fs.writeFileSync(source, rust);
      const { libraries } = await prepareCModulesAsync({
        ...input,
        projectDir: path.join(changing, 'ios'),
        workDir: path.join(changing, 'work'),
        env: rustForWasi!,
        mode: 'auto',
      });
      return libraries[0]!.route;
    };
    expect(await routeOf(`${original}#[cfg(target_arch = "wasm32")]\ncompile_error!("not here");\n`)).toBe('host');
    expect(await routeOf(original)).toBe('wasm');
    expect(await routeOf(original.replace('cfg!(target_family = "wasm")', 'false'))).toBe('host');
    // Having a thread somewhere isn't starting one from what the app can call.
    expect(await routeOf(`${original}pub fn unused() { std::thread::spawn(|| ()); }\n`)).toBe('wasm');
  }, BUILD_TIMEOUT_MS);

  test('reads a header that the module map names outside the include path', async () => {
    const outside = path.join(workDir, 'outside');
    fs.cpSync(FIXTURE_DIR, outside, { recursive: true });
    fs.mkdirSync(path.join(outside, 'include'));
    fs.renameSync(path.join(outside, 'ios/Bridge/tally.h'), path.join(outside, 'include/tally.h'));
    const map = path.join(outside, 'ios/Bridge/module.modulemap');
    fs.writeFileSync(map, fs.readFileSync(map, 'utf8').replace('"tally.h"', '"../../include/tally.h"'));
    const { cModules } = scanSwiftUIProject(path.join(outside, 'ios'));
    const found = await prepareCModulesAsync({
      ...input,
      cModules: cModules!,
      projectDir: path.join(outside, 'ios'),
      workDir: path.join(outside, 'work'),
      mode: 'host',
    });
    expect(found.hosted!.interface.functions.map((fn) => fn.name)).toContain('tally_start');
    expect(found.notBuilt).toEqual(['c++']);
  }, BUILD_TIMEOUT_MS);
});

/** Reads the first frame and leaves the stream open, because closing it ends the launch. */
async function readLaunch(
  stream: ReadableStream<Uint8Array>
): Promise<CModuleLaunch & { ended: Promise<void> }> {
  const opened = Promise.withResolvers<CModuleLaunch>();
  const ended = readChunks(
    stream,
    createFrameSplitter((frame) => opened.resolve(JSON.parse(new TextDecoder().decode(frame)) as CModuleLaunch))
  );
  return { ...(await opened.promise), ended };
}

type GuestExports = Record<string, (...args: number[]) => number | bigint>;

async function instantiateGuest(
  guest: WebAssembly.Module,
  moduleInterface: CModuleInterface,
  transport: CModuleTransport,
  onPosted: () => void
): Promise<GuestExports> {
  let instance: WebAssembly.Instance;
  const env = createCModuleImports({ interface: moduleInterface, transport, exports: () => instance.exports, onPosted });
  instance = await WebAssembly.instantiate(guest, { env });
  return instance.exports as GuestExports;
}

function readText(exports: GuestExports, pointer: number): string {
  const bytes = new Uint8Array((exports.memory as unknown as WebAssembly.Memory).buffer);
  return new TextDecoder().decode(bytes.subarray(pointer, bytes.indexOf(0, pointer)));
}
