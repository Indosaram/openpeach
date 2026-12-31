import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  InterfaceBuilderCompileError,
  WasmPointerMarshaller,
  compileInterfaceBuilderToSwift,
  compileMslToWgsl,
  computeLayout,
  encode3DRgbaToPng,
  getCanvasKit,
  instantiateSwiftWasmApp,
  liftXcframeworkArm64ToWasm,
  parseInterfaceBuilderXml,
  parsePodspec,
  render3DSceneDescriptorToRgba,
  renderSceneWithSkia,
  resolveCocoaPodsProject,
  resolveSwiftWasmTarget,
  scanSwiftUIProject,
  type LayoutNode,
  type SceneNodeInput,
} from '../src/index.ts';
import {
  C_MODULE_ENDPOINT,
  createCModuleImports,
  getCModuleAppHandleCount,
  openCModuleTransport,
  releaseAllCModuleHandles,
  releaseCModuleAppHandle,
  type CModuleTransport,
} from '../src/c-module-bridge.ts';
import { C_FRAME, CFrameReader, CFrameWriter } from '../src/c-module-interface.ts';
import { parseXmlDom } from '../src/ib-compiler.ts';
import {
  OP_COMMIT,
  OP_FIELD,
  OP_KIND,
  OP_ROLE,
  OP_SEMANTICS,
  OP_VT,
  decodeCommit,
  decodeSemantics,
  encodeCommit,
  encodeSemantics,
  type CommitSemantics,
} from '../src/scene-commit-format.ts';
import {
  executeUnifiedNativeObjCPlan,
  liftBinaryXcframeworkTargets,
} from '../src/swiftwasm-builder.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function lengthPrefixedFrame(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  new DataView(out.buffer).setBigUint64(0, BigInt(payload.byteLength), true);
  out.set(payload, 8);
  return out;
}

describe('Phase 3: Production iOS Engine, ObjC Runtime, CocoaPods, IB, wasm64, RTL & 3D', () => {
  test('CocoaPods parses .podspec.json with subspecs/ios overrides and resolves local + cached pods & header search paths', () => {
    const root = makeTempDir('openpeach-p3-pods-');
    const cacheDir = path.join(root, 'pod-cache');
    try {
      const podspecJson = JSON.stringify({
        name: 'AwesomeKit',
        version: '2.1.0',
        module_name: 'AwesomeKit',
        default_subspecs: ['Core'],
        header_mappings_dir: 'Headers',
        public_header_files: 'Headers/**/*.h',
        user_target_xcconfig: {
          HEADER_SEARCH_PATHS: '"${PODS_ROOT}/Headers/Public/AwesomeKit" "$(PODS_ROOT)/AwesomeKit/Headers"',
          GCC_PREPROCESSOR_DEFINITIONS: ['AWESOME_ENABLED=1', 'OPENPEACH_POD=1'],
        },
        ios: {
          frameworks: ['UIKit', 'MapKit'],
        },
        subspecs: [
          {
            name: 'Core',
            source_files: 'Sources/**/*.swift',
            public_header_files: 'Headers/**/*.h',
          },
          {
            name: 'Extras',
            source_files: 'Extras/**/*.swift',
          },
        ],
      });

      const parsed = parsePodspec(podspecJson, 'AwesomeKit.podspec.json');
      expect(parsed.name).toBe('AwesomeKit');
      expect(parsed.version).toBe('2.1.0');
      expect(parsed.defaultSubspecs).toEqual(['Core']);
      expect(parsed.subspecs.Core?.sourceFiles).toContain('Sources/**/*.swift');
      expect(parsed.subspecs.Extras?.sourceFiles).toContain('Extras/**/*.swift');
      expect(parsed.frameworks).toContain('MapKit');
      expect(parsed.headerSearchPaths.length).toBeGreaterThanOrEqual(1);
      expect(parsed.preprocessorDefinitions).toContain('AWESOME_ENABLED=1');

      fs.writeFileSync(
        path.join(root, 'Podfile'),
        `platform :ios, '17.0'\ntarget 'DemoApp' do\n  pod 'AwesomeKit', '2.1.0'\n  pod 'CachedPod', '1.0.0'\nend\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(root, 'Podfile.lock'),
        `PODS:\n  - AwesomeKit (2.1.0)\n  - CachedPod (1.0.0)\n`,
        'utf8'
      );
      fs.mkdirSync(path.join(root, 'Pods', 'Local Podspecs'), { recursive: true });
      fs.writeFileSync(path.join(root, 'Pods', 'Local Podspecs', 'AwesomeKit.podspec.json'), podspecJson, 'utf8');
      fs.mkdirSync(path.join(root, 'Pods', 'AwesomeKit', 'Sources'), { recursive: true });
      fs.writeFileSync(path.join(root, 'Pods', 'AwesomeKit', 'Sources', 'Awesome.swift'), 'public struct Awesome {}\n', 'utf8');
      fs.mkdirSync(path.join(root, 'Pods', 'AwesomeKit', 'Headers'), { recursive: true });
      fs.writeFileSync(path.join(root, 'Pods', 'AwesomeKit', 'Headers', 'Awesome.h'), 'int awesome_fn(void);\n', 'utf8');
      fs.mkdirSync(path.join(root, 'Pods', 'Headers', 'Public', 'AwesomeKit'), { recursive: true });
      fs.writeFileSync(path.join(root, 'Pods', 'Headers', 'Public', 'AwesomeKit', 'Awesome.h'), 'int awesome_fn(void);\n', 'utf8');

      const cachedPodRoot = path.join(cacheDir, 'Pods', 'Release', 'CachedPod', '1.0.0');
      fs.mkdirSync(path.join(cachedPodRoot, 'Sources'), { recursive: true });
      fs.writeFileSync(
        path.join(cachedPodRoot, 'CachedPod.podspec.json'),
        JSON.stringify({ name: 'CachedPod', version: '1.0.0', source_files: 'Sources/**/*.swift' }),
        'utf8'
      );
      fs.writeFileSync(path.join(cachedPodRoot, 'Sources', 'Cached.swift'), 'public struct Cached {}\n', 'utf8');

      const resolved = resolveCocoaPodsProject(root, { cacheDirs: [cacheDir] });
      expect(resolved.pods.map((p) => p.name)).toContain('AwesomeKit');
      expect(resolved.pods.map((p) => p.name)).toContain('CachedPod');
      expect(resolved.swiftSources.some((p) => p.endsWith('Awesome.swift'))).toBe(true);
      expect(resolved.swiftSources.some((p) => p.endsWith('Cached.swift'))).toBe(true);
      expect(resolved.headerSearchPaths.some((p) => p.includes('Headers/Public'))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('Interface Builder streaming XML DOM parser supports CDATA/entities/expanded UIKit tags/segues/variations/constraints', () => {
    const dom = parseXmlDom(
      `<?xml version="1.0" encoding="UTF-8"?>
      <!-- comment -->
      <root attr="A &amp; B &lt;tag&gt; &#x27;ok&#x27;"><![CDATA[raw <text>]]></root>`
    );
    expect(dom?.tag).toBe('root');
    expect(dom?.attrs.attr).toBe("A & B <tag> 'ok'");
    expect(dom?.text).toContain('raw <text>');

    expect(() => parseXmlDom('<root><child></other></root>', 'Broken.xib')).toThrow(InterfaceBuilderCompileError);

    const storyboard = `<?xml version="1.0" encoding="UTF-8"?>
    <document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0" initialViewController="vc-1">
      <scenes>
        <scene sceneID="s-1">
          <objects>
            <viewController id="vc-1" customClass="ExplorerViewController" storyboardIdentifier="ExplorerVC">
              <view key="view" id="root-v">
                <rect key="frame" x="0" y="0" width="390" height="844"/>
                <subviews>
                  <mapView id="map-1" mapType="standard">
                    <rect key="frame" x="0" y="0" width="390" height="240"/>
                  </mapView>
                  <wkWebView id="web-1">
                    <rect key="frame" x="0" y="250" width="390" height="200"/>
                  </wkWebView>
                  <datePicker id="dp-1" datePickerMode="date"/>
                  <pickerView id="pv-1"/>
                  <pageControl id="pc-1" numberOfPages="4" currentPage="1"/>
                  <collectionView id="cv-1">
                    <cells>
                      <collectionViewCell id="cell-1" reuseIdentifier="PhotoCell"/>
                    </cells>
                  </collectionView>
                </subviews>
                <constraints>
                  <constraint id="c-1" firstItem="map-1" firstAttribute="height" secondItem="root-v" secondAttribute="height" multiplier="1/3" constant="0"/>
                </constraints>
                <variation key="heightClass=regular-widthClass=compact">
                  <mask key="subviews"/>
                </variation>
              </view>
              <connections>
                <segue destination="ref-1" kind="show" identifier="ShowSettings" id="seg-1"/>
              </connections>
            </viewController>
            <viewControllerPlaceholder storyboardName="Settings" referencedIdentifier="SettingsRoot" id="ref-1"/>
          </objects>
        </scene>
      </scenes>
    </document>`;

    const parsed = parseInterfaceBuilderXml(storyboard, 'Explorer.storyboard');
    expect(parsed.controllers.length).toBe(1);
    expect(parsed.storyboardReferences?.length).toBe(1);
    expect(parsed.storyboardReferences?.[0]?.storyboardName).toBe('Settings');
    expect(parsed.controllers[0]?.segues?.[0]?.identifier).toBe('ShowSettings');

    const swift = compileInterfaceBuilderToSwift(parsed);
    expect(swift).toContain('import MapKit');
    expect(swift).toContain('import WebKit');
    expect(swift).toContain('MKMapView');
    expect(swift).toContain('WKWebView');
    expect(swift).toContain('UICollectionView');
    expect(swift).toContain('IBPageControl pages: 4, current: 1');
    expect(swift).toContain('IBDatePicker mode: date');
    expect(swift).toContain('IBReuseIdentifier: PhotoCell');
    expect(swift).toContain('multiplier: 0.333333');
    expect(swift).toContain('IBStoryboardReference: ref-1 -> Settings#SettingsRoot');
    expect(swift).toContain('IBSegue: ShowSettings');
  });

  test('Scanner wires .xcconfig, CocoaPods, and Storyboard/XIB compilation into ScannedSwiftUIProject', () => {
    const root = makeTempDir('openpeach-p3-scan-');
    try {
      fs.writeFileSync(
        path.join(root, 'App.swift'),
        `import SwiftUI\n@main struct DemoApp: App { var body: some Scene { WindowGroup { Text("Hi") } } }\n`,
        'utf8'
      );
      fs.mkdirSync(path.join(root, 'CustomHeaders'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'Debug.xcconfig'),
        `SWIFT_ACTIVE_COMPILATION_CONDITIONS = $(inherited) PHASE3_XCCONFIG\nHEADER_SEARCH_PATHS = $(inherited) "$(PROJECT_DIR)/CustomHeaders"\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(root, 'Podfile'),
        `platform :ios, '17.0'\ntarget 'Demo' do\n  pod 'MiniPod', '0.1.0'\nend\n`,
        'utf8'
      );
      fs.mkdirSync(path.join(root, 'Pods', 'MiniPod', 'Sources'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'Pods', 'MiniPod', 'MiniPod.podspec.json'),
        JSON.stringify({ name: 'MiniPod', version: '0.1.0', source_files: 'Sources/**/*.swift' }),
        'utf8'
      );
      fs.writeFileSync(path.join(root, 'Pods', 'MiniPod', 'Sources', 'Mini.swift'), 'public let miniVal = 1\n', 'utf8');
      fs.writeFileSync(
        path.join(root, 'Launch.xib'),
        `<?xml version="1.0" encoding="UTF-8"?>
        <document type="com.apple.InterfaceBuilder3.CocoaTouch.XIB" version="3.0">
          <objects>
            <view id="v1" customClass="LaunchView">
              <rect key="frame" x="0" y="0" width="320" height="480"/>
              <subviews>
                <label id="l1" text="Loading..."/>
              </subviews>
            </view>
          </objects>
        </document>`,
        'utf8'
      );

      const scan = scanSwiftUIProject(root);
      expect(scan.cocoapods?.pods.some((p) => p.name === 'MiniPod')).toBe(true);
      expect(scan.interfaceBuilderFiles?.some((f) => f.endsWith('Launch.xib'))).toBe(true);
      expect(scan.compiledInterfaceBuilder?.length).toBe(1);
      expect(scan.compiledInterfaceBuilder?.[0]?.swiftSource).toContain('Loading...');
      expect(scan.xcconfigFiles?.some((f) => f.endsWith('Debug.xcconfig'))).toBe(true);
      expect(scan.compilationConditions).toContain('PHASE3_XCCONFIG');
      expect((scan.headerSearchPaths ?? []).some((p) => p.includes('CustomHeaders'))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('Builder resolves wasm64 target, builds unified ObjC plan, and lifts ARM64 XCFramework binary target', () => {
    const defaultTarget = resolveSwiftWasmTarget({});
    expect(defaultTarget.targetTriple).toBe('wasm32-unknown-wasip1');
    expect(defaultTarget.pointerBits).toBe(32);

    const wasm64Target = resolveSwiftWasmTarget({ preferWasm64: true });
    expect(['wasm64-unknown-wasip1', 'wasm32-unknown-wasip1']).toContain(wasm64Target.targetTriple);
    expect(wasm64Target.pointerBits).toBe(wasm64Target.targetTriple === 'wasm64-unknown-wasip1' ? 64 : 32);

    const root = makeTempDir('openpeach-p3-builder-');
    const workspaceRoot = path.resolve(import.meta.dir, '../../..');
    try {
      fs.writeFileSync(path.join(root, 'App.swift'), 'import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { Text("A") } } }\n');
      fs.writeFileSync(path.join(root, 'Helper.m'), '@interface Helper @end\n@implementation Helper @end\n');
      const scan = scanSwiftUIProject(root);
      const objcOut = executeUnifiedNativeObjCPlan(scan, {
        workspaceRoot,
        cacheDir: path.join(root, 'cache'),
        targetTriple: 'wasm32-unknown-wasip1',
        swiftSdk: defaultTarget.swiftSdk,
      });
      expect(objcOut).not.toBeNull();
      expect(objcOut?.plan.objcFiles.length).toBe(1);
      expect(objcOut?.plan.objcRuntimeSource).toContain('objc_runtime.c');

      // Minimal ARM64 Mach-O XCFramework fixture for liftBinaryXcframeworkTargets
      const xcfDir = path.join(root, 'VendorMath.xcframework');
      const sliceDir = path.join(xcfDir, 'ios-arm64', 'VendorMath.framework');
      fs.mkdirSync(sliceDir, { recursive: true });
      fs.writeFileSync(
        path.join(xcfDir, 'Info.plist'),
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
          <key>AvailableLibraries</key><array><dict>
            <key>LibraryIdentifier</key><string>ios-arm64</string>
            <key>LibraryPath</key><string>VendorMath.framework</string>
            <key>SupportedArchitectures</key><array><string>arm64</string></array>
            <key>SupportedPlatform</key><string>ios</string>
          </dict></array></dict></plist>`,
        'utf8'
      );
      const macho = Buffer.alloc(64);
      macho.writeUInt32LE(0xfeedfacf, 0);
      macho.writeInt32LE(0x0100000c, 4);
      macho.writeUInt32LE(0xd65f03c0, 32);
      fs.writeFileSync(path.join(sliceDir, 'VendorMath'), macho);

      const scanWithBinary = {
        ...scan,
        swiftPackageDependencies: [
          {
            identity: 'vendormath',
            name: 'VendorMath',
            url: xcfDir,
            source: 'Package.swift' as const,
            products: ['VendorMath'],
            requirement: { kind: 'localPath' as const, path: xcfDir },
            isBinaryTarget: true,
          },
        ],
      };
      const lifted = liftBinaryXcframeworkTargets(scanWithBinary, path.join(root, 'cache'));
      expect(lifted.lifted.length).toBe(1);
      expect(fs.existsSync(lifted.lifted[0]!.wasmPath)).toBe(true);
      expect(lifted.diagnostics.some((d) => d.message.includes('VendorMath'))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('c-module-bridge preserves live handles without premature eviction, guards multi-handle destructors, and provides non-blocking async transport', async () => {
    let nextAddr = 1024;
    const allocated = new Set<number>();
    const freed: number[] = [];
    const memory = new WebAssembly.Memory({ initial: 1 });
    let nextServerHandle = 100n;
    const seenHandleArgs: bigint[] = [];

    const transport: CModuleTransport = {
      homeDirectory: '/tmp',
      exchange(frame: Uint8Array<ArrayBuffer>) {
        const reader = new CFrameReader(frame);
        const kind = Number(reader.integer());
        const fnIndex = Number(reader.integer());
        expect(kind).toBe(C_FRAME.call);
        const writer = new CFrameWriter();
        writer.integer(C_FRAME.result);
        if (fnIndex === 0) {
          writer.integer(nextServerHandle++);
        } else if (fnIndex === 2) {
          seenHandleArgs.push(reader.integer());
          writer.integer(1);
        } else if (fnIndex === 3) {
          seenHandleArgs.push(reader.integer(), reader.integer());
          writer.integer(0);
        } else if (fnIndex === 4) {
          // kv_delete(dbHandle, keyStr): 1 handle + 1 text
          seenHandleArgs.push(reader.integer());
          reader.data();
          writer.integer(0);
        } else {
          seenHandleArgs.push(reader.integer());
          writer.integer(0);
        }
        return writer.finish();
      },
      listen() {},
    };

    const imports = createCModuleImports({
      interface: {
        functions: [
          { name: 'obj_create', params: [], result: { kind: 'handle', type: 'Obj' } },
          { name: 'obj_destroy', params: [{ kind: 'handle', type: 'Obj' }], result: { kind: 'void' } },
          { name: 'obj_ping', params: [{ kind: 'handle', type: 'Obj' }], result: { kind: 'scalar', scalar: 'i32' } },
          {
            name: 'db_cursor_close',
            params: [
              { kind: 'handle', type: 'Db' },
              { kind: 'handle', type: 'Cursor' },
            ],
            result: { kind: 'void' },
          },
          {
            name: 'kv_delete',
            params: [
              { kind: 'handle', type: 'Db' },
              { kind: 'text' },
            ],
            result: { kind: 'void' },
          },
          { name: 'item_unref', params: [{ kind: 'handle', type: 'Obj' }], result: { kind: 'void' } },
          { name: 'db_close', params: [{ kind: 'handle', type: 'Db' }], result: { kind: 'void' } },
        ],
        callbacks: [],
        records: [],
      },
      transport,
      exports: () =>
        ({
          memory,
          malloc: (size: number) => {
            const addr = nextAddr;
            nextAddr += Math.max(8, size);
            allocated.add(addr);
            return addr;
          },
          free: (addr: number) => {
            allocated.delete(addr);
            freed.push(addr);
          },
        }) as unknown as WebAssembly.Exports,
      onPosted: () => {},
      maxHandles: 4,
    });

    // Allocate 6 handles with soft threshold maxHandles=4 -> all 6 live handles MUST remain valid (no UAF eviction)
    const handles: number[] = [];
    for (let i = 0; i < 6; i++) {
      handles.push(Number(imports.obj_create!()));
    }
    expect(getCModuleAppHandleCount(imports)).toBe(6);
    expect(freed.length).toBe(0);
    // Oldest live handle is still usable
    expect(imports.obj_ping!(handles[0]!)).toBe(1);

    // Multi-handle destructor (`db_cursor_close(db, cursor)`) MUST NOT auto-free the parent `db` handle
    imports.db_cursor_close!(handles[0]!, handles[1]!);
    expect(getCModuleAppHandleCount(imports)).toBe(6);
    expect(freed.length).toBe(0);
    expect(imports.obj_ping!(handles[0]!)).toBe(1);

    // M5: Multi-argument container API (`kv_delete(dbHandle, keyStr)`) and `item_unref(handle)` MUST NOT release the live handle
    const keyPtr = 64;
    new Uint8Array(memory.buffer, keyPtr, 4).set([107, 101, 121, 0]);
    imports.kv_delete!(handles[0]!, keyPtr);
    expect(getCModuleAppHandleCount(imports)).toBe(6);
    expect(freed.length).toBe(0);
    imports.item_unref!(handles[0]!);
    expect(getCModuleAppHandleCount(imports)).toBe(6);
    expect(freed.length).toBe(0);
    expect(imports.obj_ping!(handles[0]!)).toBe(1);

    // Single-argument destructor `db_close(dbHandle)` DOES release its handle immediately
    imports.db_close!(handles[3]!);
    expect(getCModuleAppHandleCount(imports)).toBe(5);
    expect(freed.length).toBe(1);

    // Single-handle destructor frees its handle immediately
    imports.obj_destroy!(handles[5]!);
    expect(getCModuleAppHandleCount(imports)).toBe(4);
    expect(freed.length).toBe(2);

    // Manual release + releaseAll
    expect(releaseCModuleAppHandle(imports, handles[4]!)).toBe(true);
    expect(getCModuleAppHandleCount(imports)).toBe(3);
    expect(releaseAllCModuleHandles(imports)).toBe(3);
    expect(getCModuleAppHandleCount(imports)).toBe(0);
    expect(allocated.size).toBe(0);

    // Non-blocking async transport via fetchFn (no synchronous XHR!)
    let asyncCalls = 0;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`${C_MODULE_ENDPOINT}/open`)) {
        const launchPayload = new TextEncoder().encode(
          JSON.stringify({ launch: 'launch-async-1', homeDirectory: '/tmp', socket: false })
        );
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(lengthPrefixedFrame(launchPayload));
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (url.includes('/exchange')) {
        asyncCalls += 1;
        expect(init?.method).toBe('POST');
        return new Response(Buffer.from(lengthPrefixedFrame(new Uint8Array([0, 42]))), { status: 200 });
      }
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    const asyncTransport = await openCModuleTransport(C_MODULE_ENDPOINT, {
      mode: 'async',
      fetchFn: mockFetch,
    });
    expect(typeof asyncTransport.exchangeAsync).toBe('function');
    // Sync exchange must refuse in 'async' mode to prevent main-thread blocking
    expect(() => asyncTransport.exchange(new Uint8Array([1, 2, 3]))).toThrow(/async mode/);
    const reply = await asyncTransport.exchangeAsync!(new Uint8Array([1, 2, 3]));
    expect(asyncCalls).toBe(1);
    expect(Array.from(reply)).toEqual([0, 42]);
  });

  test('scene-commit-format encodes/decodes RTL, locale, mapRegion/annotations & scene3dDescriptor cleanly with v1 wire parity', () => {
    const mapSem: CommitSemantics = {
      role: OP_ROLE.NONE,
      roleName: 'View',
      title: 'Apple Park',
      actionTarget: 'openpeach:map',
      textValue: JSON.stringify({
        latitude: 37.3346,
        longitude: -122.009,
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
        annotations: [{ title: 'HQ', latitude: 37.3346, longitude: -122.009 }],
      }),
      layoutDirection: 'rtl',
      locale: 'ar-SA',
    };
    const encodedMap = encodeSemantics(mapSem);
    const view = new DataView(encodedMap.buffer, encodedMap.byteOffset, encodedMap.byteLength);
    expect(view.getUint32(0, true)).toBe(OP_SEMANTICS.VERSION);
    expect(view.getUint32(8, true)).toBeLessThanOrEqual(255);

    const decodedMap = decodeSemantics(encodedMap);
    expect(decodedMap.layoutDirection).toBe('rtl');
    expect(decodedMap.locale).toBe('ar-SA');
    expect(decodedMap.actionTarget).toBe('openpeach:map');
    expect(decodedMap.mapRegion?.latitude).toBeCloseTo(37.3346, 4);
    expect(decodedMap.mapAnnotations?.[0]?.title).toBe('HQ');

    const scene3dSem: CommitSemantics = {
      role: OP_ROLE.NONE,
      roleName: 'View',
      title: 'RealityKit',
      actionTarget: 'openpeach:scene3d',
      textValue: JSON.stringify({
        framework: 'RealityKit',
        width: 120,
        height: 90,
        camera: { eye: [0, 1.5, 4], target: [0, 0, 0], fovDeg: 55 },
        nodes: [
          {
            kind: 'box',
            position: [0, 0, 0],
            size: 1.5,
            rotationYRad: 0.4,
            material: { r: 0.9, g: 0.2, b: 0.2, metallic: 0.1, roughness: 0.4 },
          },
        ],
      }),
    };
    const decoded3d = decodeSemantics(encodeSemantics(scene3dSem));
    expect(decoded3d.actionTarget).toBe('openpeach:scene3d');
    expect(decoded3d.scene3dDescriptor?.framework).toBe('RealityKit');

    const commitBytes = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        {
          op: 'setLayer',
          id: 1,
          fields: [{ field: OP_FIELD.SEMANTICS.id, value: { type: OP_VT.BYTES, value: encodedMap } }],
        },
      ],
    });
    expect(commitBytes.byteLength).toBeGreaterThanOrEqual(OP_COMMIT.HEADER_SIZE);
    const decodedCommit = decodeCommit(commitBytes);
    expect(decodedCommit.ops.length).toBe(2);
  });

  test('SwiftWasm runtime enforces bounded tick budget guard (Scrumdinger anti-hang) and 64-bit pointer safety', async () => {
    const marshaller = new WasmPointerMarshaller(64);
    expect(marshaller.toHostOffset(4096n)).toBe(4096);
    expect(marshaller.fromHostOffset(4096)).toBe(4096n);
    expect(() => marshaller.toHostOffset(0x1_0000_0000n)).toThrow();

    // Minimal hand-assembled Wasm binary exporting memory (1 page), op_alloc, op_free, and op_run_loop_tick -> 1 (OP_TICK.NEEDS_FRAME)
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x0e, 0x03,
      0x60, 0x00, 0x01, 0x7f,
      0x60, 0x01, 0x7f, 0x01, 0x7f,
      0x60, 0x01, 0x7f, 0x00,
      0x03, 0x04, 0x03, 0x00, 0x01, 0x02,
      0x05, 0x03, 0x01, 0x00, 0x01,
      0x07, 0x32, 0x04,
      0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
      0x10, 0x6f, 0x70, 0x5f, 0x72, 0x75, 0x6e, 0x5f, 0x6c, 0x6f, 0x6f, 0x70, 0x5f, 0x74, 0x69, 0x63, 0x6b, 0x00, 0x00,
      0x08, 0x6f, 0x70, 0x5f, 0x61, 0x6c, 0x6c, 0x6f, 0x63, 0x00, 0x01,
      0x07, 0x6f, 0x70, 0x5f, 0x66, 0x72, 0x65, 0x65, 0x00, 0x02,
      0x0a, 0x0f, 0x03,
      0x04, 0x00, 0x41, 0x01, 0x0b,
      0x05, 0x00, 0x41, 0x80, 0x08, 0x0b,
      0x02, 0x00, 0x0b,
    ]);

    const handle = await instantiateSwiftWasmApp({
      wasmBytes,
      layoutDirection: 'rtl',
      locale: 'ar-SA',
      maxConsecutiveTicks: 6,
      autoInit: false,
    });

    const tickResults: number[] = [];
    for (let i = 0; i < 10; i++) {
      tickResults.push(handle.runLoopTick());
    }
    expect(tickResults.slice(0, 5).every((r) => r === 1)).toBe(true);
    expect(tickResults[5]).toBe(0);

    handle.setScreenConfig({ layoutDirection: 'ltr', locale: 'en-US' });
    expect(handle.runLoopTick()).toBe(1);
  });

  test('Skia renderer mirrors RTL HStack layout, renders real 3D Scene3D pixels & MapKit annotations, and index.ts exports 3D/shader/lifter symbols', async () => {
    expect(typeof render3DSceneDescriptorToRgba).toBe('function');
    expect(typeof encode3DRgbaToPng).toBe('function');
    expect(typeof compileMslToWgsl).toBe('function');
    expect(typeof liftXcframeworkArm64ToWasm).toBe('function');

    // 1. RTL vs LTR HStack mirroring test
    const makeRowInput = (dir: 'ltr' | 'rtl'): SceneNodeInput => ({
      type: 'View',
      style: {
        width: 200,
        height: 80,
        flexDirection: 'row',
        layoutDirection: dir,
        locale: dir === 'rtl' ? 'ar-SA' : 'en-US',
        backgroundColor: '#FFFFFF',
      },
      children: [
        { type: 'View', style: { width: 80, height: 80, backgroundColor: '#FF0000' } },
        { type: 'View', style: { width: 80, height: 80, backgroundColor: '#0000FF' } },
      ],
    });

    const ltrRender = await renderSceneWithSkia(
      computeLayout(makeRowInput('ltr'), { x: 0, y: 0, width: 200, height: 80 }),
      { width: 200, height: 80, scale: 1 }
    );
    const rtlRender = await renderSceneWithSkia(
      computeLayout(makeRowInput('rtl'), { x: 0, y: 0, width: 200, height: 80 }),
      { width: 200, height: 80, scale: 1, layoutDirection: 'rtl', locale: 'ar-SA' }
    );

    const sampleRgb = (rgba: Uint8Array, w: number, x: number, y: number): [number, number, number] => {
      const i = (y * w + x) * 4;
      return [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
    };
    const ltrLeft = sampleRgb(ltrRender.rgba, 200, 20, 40);
    const rtlRight = sampleRgb(rtlRender.rgba, 200, 180, 40);
    const rtlLeft = sampleRgb(rtlRender.rgba, 200, 20, 40);
    expect(ltrLeft[0]).toBeGreaterThan(200);
    expect(ltrLeft[2]).toBeLessThan(30);
    expect(rtlRight[0]).toBeGreaterThan(200);
    expect(rtlRight[2]).toBeLessThan(30);
    expect(rtlLeft[0]).toBeGreaterThan(200);
    expect(rtlLeft[1]).toBeGreaterThan(200);
    expect(rtlLeft[2]).toBeGreaterThan(200);

    // 2. Real 3D Scene3D descriptor rasterization inside Skia view bounds
    const scene3dLayout: LayoutNode = computeLayout(
      { type: 'View', style: { width: 160, height: 120, backgroundColor: '#111111' } },
      { x: 0, y: 0, width: 160, height: 120 }
    );
    (scene3dLayout as unknown as Record<string, unknown>).scene3dDescriptor = {
      framework: 'RealityKit',
      width: 160,
      height: 120,
      camera: { eye: [0, 1.2, 3.5], target: [0, 0, 0], fovDeg: 55 },
      nodes: [
        {
          name: 'HeroCube',
          kind: 'box',
          position: [0, 0, 0],
          size: 1.6,
          rotationYRad: 0.5,
          material: { r: 0.95, g: 0.25, b: 0.15, metallic: 0.2, roughness: 0.35 },
        },
      ],
    };
    const render3d = await renderSceneWithSkia(scene3dLayout, { width: 160, height: 120, scale: 1 });
    let orangePixels = 0;
    for (let i = 0; i < render3d.rgba.length; i += 4) {
      if (render3d.rgba[i]! > 100 && render3d.rgba[i]! > render3d.rgba[i + 2]! + 40) {
        orangePixels += 1;
      }
    }
    expect(orangePixels).toBeGreaterThan(200);

    // 3. Real MapKit annotation pin rendering
    const mapLayout: LayoutNode = computeLayout(
      { type: 'View', style: { width: 200, height: 140, backgroundColor: '#DCE8D5' } },
      { x: 0, y: 0, width: 200, height: 140 }
    );
    (mapLayout as unknown as Record<string, unknown>).mapRegion = {
      latitude: 37.3346,
      longitude: -122.009,
      latitudeDelta: 0.04,
      longitudeDelta: 0.04,
    };
    (mapLayout as unknown as Record<string, unknown>).mapAnnotations = [
      { title: 'Apple Park', latitude: 37.3346, longitude: -122.009 },
    ];
    const renderMap = await renderSceneWithSkia(mapLayout, { width: 200, height: 140, scale: 1 });
    let redPinPixels = 0;
    for (let y = 55; y <= 85; y++) {
      for (let x = 85; x <= 115; x++) {
        const [r, g, b] = sampleRgb(renderMap.rgba, 200, x, y);
        if (r > 180 && g < 100 && b < 100) redPinPixels += 1;
      }
    }
    expect(redPinPixels).toBeGreaterThan(10);

    // 4. Verify compositor-worker.js includes RTL/locale & 3D rasterizer wiring, valid JS syntax,
    //    and M4 RTL dirty-rect & worldBounds coordinate-space parity (including under ancestor scale + partial repaint).
    const workerPath = path.resolve(import.meta.dir, '../../web/public/compositor-worker.js');
    const workerSource = fs.readFileSync(workerPath, 'utf8');
    expect(workerSource).toContain('TextDirection.RTL');
    expect(workerSource).toContain('rasterize3DDescriptorWorker');
    const ck = await getCanvasKit();
    const mockSelf: Record<string, unknown> = {
      location: { href: 'http://127.0.0.1/compositor-worker.js' },
      postMessage() {},
    };
    new Function('self', 'performance', workerSource)(mockSelf, { now: () => 1000 });
    const internals = mockSelf.__OPENPEACH_COMPOSITOR_INTERNALS__ as {
      initForTest: (opts: unknown) => void;
      renderSceneForTest: (scene: unknown) => { pngBytes?: Uint8Array | null } | null;
      getSkiaLifecycleStats: () => { lastDirtyRect: { x: number; y: number; width: number; height: number } | null; lastDirtyRectClipped: boolean };
      collectSceneLayerRecords: (
        root: unknown,
        viewport: { x: number; y: number; width: number; height: number },
        dt: number,
        prevRoot: unknown
      ) => {
        root: unknown;
        previous: Map<string, { worldBounds: { x: number; y: number; width: number; height: number } | null }> | null;
        current: Map<string, { worldBounds: { x: number; y: number; width: number; height: number } | null }>;
        glassLayers: unknown[];
      };
      computeDirtyUnionForFrame: (
        prev: Map<string, unknown> | null,
        curr: Map<string, unknown>,
        glass: unknown[],
        extra: unknown[],
        viewport: { x: number; y: number; width: number; height: number }
      ) => { dirtyUnion: { x: number; y: number; width: number; height: number } | null; isEmpty: boolean };
    };
    let capturedSurface: ReturnType<typeof ck.MakeSurface> | null = null;
    internals.initForTest({
      ck: {
        ...ck,
        MakeWebGLCanvasSurface: () => {
          capturedSurface = ck.MakeSurface(200, 80);
          return capturedSurface;
        },
      },
      targetCanvas: { width: 200, height: 80, addEventListener() {}, removeEventListener() {} },
      width: 200,
      height: 80,
      devicePixelRatio: 1,
    });
    const makeWorkerRtlScene = (redColor: string, scale = 1) => ({
      testID: 'row',
      type: 'View',
      modelRect: { x: 0, y: 0, width: 200, height: 80 },
      presentationRect: { x: 0, y: 0, width: 200, height: 80 },
      presentationTransform: scale === 1 ? undefined : { scale, anchorX: 0, anchorY: 0 },
      style: { flexDirection: 'row', layoutDirection: 'rtl', backgroundColor: '#FFFFFF' },
      children: [
        {
          testID: 'red',
          type: 'View',
          modelRect: { x: 0, y: 0, width: 80, height: 80 },
          presentationRect: { x: 0, y: 0, width: 80, height: 80 },
          style: { backgroundColor: redColor },
          children: [],
        },
        {
          testID: 'blue',
          type: 'View',
          modelRect: { x: 80, y: 0, width: 80, height: 80 },
          presentationRect: { x: 80, y: 0, width: 80, height: 80 },
          style: { backgroundColor: '#0000FF' },
          children: [],
        },
      ],
    });
    // Frame 1 (cold render) -> Frame 2 (mutate only 'red' -> '#00FF00'): partial repaint must clip strictly to mirrored x=120..200 and actually paint green there!
    internals.renderSceneForTest(makeWorkerRtlScene('#FF0000', 1));
    internals.renderSceneForTest(makeWorkerRtlScene('#00FF00', 1));
    const stats = internals.getSkiaLifecycleStats();
    expect(stats.lastDirtyRectClipped).toBe(true);
    expect(stats.lastDirtyRect).toEqual({ x: 120, y: 0, width: 80, height: 80 });
    const imgInfo = { width: 200, height: 80, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB };
    const snap = capturedSurface!.makeImageSnapshot();
    const workerPixels = snap.readPixels(0, 0, imgInfo) as Uint8Array;
    snap.delete();
    const workerRight = sampleRgb(workerPixels, 200, 160, 40);
    const workerMid = sampleRgb(workerPixels, 200, 80, 40);
    const workerLeft = sampleRgb(workerPixels, 200, 20, 40);
    // Right mirrored slot [120..200] was repainted green
    expect(workerRight[1]).toBeGreaterThan(200);
    expect(workerRight[0]).toBeLessThan(30);
    // Middle mirrored slot [40..120] remained blue
    expect(workerMid[2]).toBeGreaterThan(200);
    expect(workerMid[0]).toBeLessThan(30);
    // Left gap [0..40] remained white
    expect(workerLeft[0]).toBeGreaterThan(200);
    expect(workerLeft[1]).toBeGreaterThan(200);
    expect(workerLeft[2]).toBeGreaterThan(200);

    const vp = { x: 0, y: 0, width: 200, height: 80 };
    const f1 = internals.collectSceneLayerRecords(makeWorkerRtlScene('#FF0000', 1), vp, 0, null);
    expect(f1.current.get('id:red')?.worldBounds).toEqual({ x: 120, y: 0, width: 80, height: 80 });
    expect(f1.current.get('id:blue')?.worldBounds).toEqual({ x: 40, y: 0, width: 80, height: 80 });
    const f2 = internals.collectSceneLayerRecords(makeWorkerRtlScene('#00FF00', 1), vp, 0, f1.root);
    const dirty = internals.computeDirtyUnionForFrame(f2.previous, f2.current, f2.glassLayers, [], vp);
    expect(dirty.isEmpty).toBe(false);
    expect(dirty.dirtyUnion).toEqual({ x: 120, y: 0, width: 80, height: 80 });
    // Under ancestor scale=0.5 around (0,0), mirrored worldBounds scale accurately to x=60..100
    const fScaled = internals.collectSceneLayerRecords(makeWorkerRtlScene('#FF0000', 0.5), vp, 0, null);
    expect(fScaled.current.get('id:red')?.worldBounds).toEqual({ x: 60, y: 0, width: 40, height: 40 });
    expect(fScaled.current.get('id:blue')?.worldBounds).toEqual({ x: 20, y: 0, width: 40, height: 40 });
  });

  test('ObjCRuntime C hardening: __block heap copy, resolveInstanceMethod:, forwardingTargetForSelector:, and KVO execute cleanly', () => {
    const tmp = makeTempDir('openpeach-p3-objc-');
    const objcDir = path.resolve(import.meta.dir, '../../../swift/OpenPeachSDK/Sources/ObjCRuntime');
    const runtimeC = path.join(objcDir, 'objc_runtime.c');
    const includeDir = path.join(objcDir, 'include');
    const harnessC = path.join(tmp, 'test_objc_runtime.c');
    const binPath = path.join(tmp, 'test_objc_runtime');

    try {
      fs.writeFileSync(
        harnessC,
        `
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "op_objc_facade.h"

extern void _Block_object_assign(void *destArg, const void *object, const int flags);
extern void _Block_object_dispose(const void *object, const int flags);
extern void *_Block_copy(const void *arg);
extern void _Block_release(const void *arg);
extern void *_NSConcreteStackBlock[32];
extern void *_NSConcreteGlobalBlock[32];
extern void *_NSConcreteMallocBlock[32];

struct test_block_desc_1 {
    unsigned long reserved;
    unsigned long size;
};

struct test_block_desc_2 {
    void (*copy)(void *dst, const void *src);
    void (*dispose)(const void *src);
};

struct test_block_full_desc {
    struct test_block_desc_1 d1;
    struct test_block_desc_2 d2;
};

struct test_weak_block {
    void *isa;
    int flags;
    int reserved;
    void (*invoke)(void *, ...);
    struct test_block_desc_1 *descriptor;
    id weak_captured;
};

static int g_block_dispose_count = 0;
static id g_weak_to_disposing_block = nil;
static int g_weak_was_zero_in_dispose = 0;
static void test_weak_block_copy(void *dst, const void *src) {
    struct test_weak_block *d = (struct test_weak_block *)dst;
    const struct test_weak_block *s = (const struct test_weak_block *)src;
    _Block_object_assign(&d->weak_captured, s->weak_captured, 3 | 16);
}
static void test_weak_block_dispose(const void *src) {
    (void)src;
    g_block_dispose_count++;
    if (g_weak_to_disposing_block == nil && objc_loadWeakRetained(&g_weak_to_disposing_block) == nil) {
        g_weak_was_zero_in_dispose = 1;
    }
}

static struct test_block_full_desc g_weak_block_desc = {
    { 0, sizeof(struct test_weak_block) },
    { test_weak_block_copy, test_weak_block_dispose }
};

struct test_byref {
    void *isa;
    struct test_byref *forwarding;
    int flags;
    unsigned int size;
    void (*byref_keep)(void *dst, void *src);
    void (*byref_dispose)(void *src);
    int value;
};

static int g_keep_called = 0;
static int g_dispose_called = 0;
static void test_byref_keep(void *dst, void *src) { (void)dst; (void)src; g_keep_called++; }
static void test_byref_dispose(void *src) { (void)src; g_dispose_called++; }

static struct test_byref *make_escaped_byref(void) {
    struct test_byref stack_var;
    memset(&stack_var, 0, sizeof(stack_var));
    stack_var.forwarding = &stack_var;
    stack_var.flags = (1 << 25);
    stack_var.size = (unsigned int)sizeof(stack_var);
    stack_var.byref_keep = test_byref_keep;
    stack_var.byref_dispose = test_byref_dispose;
    stack_var.value = 1234;

    void *captured = NULL;
    _Block_object_assign(&captured, &stack_var, 8);
    assert(captured != NULL);
    assert(captured != (void *)&stack_var);
    assert(stack_var.forwarding == (struct test_byref *)captured);
    assert(stack_var.forwarding->forwarding == (struct test_byref *)captured);
    assert(g_keep_called == 1);

    stack_var.forwarding->value = 5678;

    _Block_object_dispose(&stack_var, 8);
    assert(g_dispose_called == 0);

    memset(&stack_var, 0xAA, sizeof(stack_var));
    return (struct test_byref *)captured;
}

static int32_t dynamic_answer_imp(id self, SEL _cmd) {
    (void)self; (void)_cmd;
    return 77;
}

static BOOL dynamic_resolve_instance_method(id clsSelf, SEL _cmd, SEL sel) {
    (void)_cmd;
    if (strcmp(sel_getName(sel), "dynamicAnswer") == 0) {
        class_addMethod((Class)clsSelf, sel, (IMP)dynamic_answer_imp, "i@:");
        return YES;
    }
    return NO;
}

static id g_forward_target = nil;
static id proxy_forwarding_target(id self, SEL _cmd, SEL sel) {
    (void)self; (void)_cmd;
    if (strcmp(sel_getName(sel), "forwardedValue") == 0) {
        return g_forward_target;
    }
    return nil;
}

static id g_last_target_self = nil;
static int32_t target_forwarded_value(id self, SEL _cmd) {
    (void)_cmd;
    g_last_target_self = self;
    return 999;
}

static int g_kvo_fires = 0;
static const char *g_kvo_last_key = NULL;
static void test_kvo_cb(id observer, id object, const char *keypath, id old_val, id new_val, void *ctx) {
    (void)observer; (void)object; (void)old_val; (void)new_val;
    g_kvo_fires++;
    g_kvo_last_key = keypath;
    assert(ctx == (void *)0x1234);
}

static int g_objc_kvo_calls = 0;
static id g_objc_kvo_saved_keypath = nil;
static id g_objc_kvo_copied_keypath = nil;
static char g_objc_kvo_keybuf[64] = {0};
static void objc_kvo_observe_imp(id self, SEL _cmd, id keyPath, id object, id change, void *ctx) {
    (void)self; (void)_cmd; (void)object; (void)change; (void)ctx;
    size_t len = 0;
    const char *utf8 = op_objc_constant_string_utf8(keyPath, &len);
    assert(utf8 != NULL);
    assert(len < sizeof(g_objc_kvo_keybuf));
    memcpy(g_objc_kvo_keybuf, utf8, len);
    g_objc_kvo_keybuf[len] = '\\0';
    objc_storeStrong(&g_objc_kvo_saved_keypath, keyPath);
    g_objc_kvo_copied_keypath = op_objc_send_id(keyPath, sel_registerName("copy"));
    g_objc_kvo_calls++;
}

static int g_reentrant_second_fires = 0;
static id g_reentrant_second_obs = nil;
static void reentrant_removing_cb(id observer, id object, const char *keypath, id old_val, id new_val, void *ctx) {
    (void)observer; (void)old_val; (void)new_val; (void)ctx;
    if (g_reentrant_second_obs) {
        op_objc_remove_observer(object, g_reentrant_second_obs, keypath);
    }
}
static void reentrant_second_cb(id observer, id object, const char *keypath, id old_val, id new_val, void *ctx) {
    (void)observer; (void)object; (void)keypath; (void)old_val; (void)new_val; (void)ctx;
    g_reentrant_second_fires++;
}

static int g_dealloc_count = 0;
static void tracked_dealloc(id self, SEL _cmd) {
    (void)_cmd;
    g_dealloc_count++;
    object_dispose(self);
}

int main(void) {
    struct test_byref *heap_byref = make_escaped_byref();
    assert(heap_byref->value == 5678);
    _Block_object_dispose(heap_byref, 8);
    assert(g_dispose_called == 1);

    /* B1: Global block is immortal; malloc block retains/releases via _Block_copy/_Block_release
       and unregisters internal weak slots before free; BYREF_CALLER does not double-retain/release. */
    struct test_weak_block global_blk;
    memset(&global_blk, 0, sizeof(global_blk));
    global_blk.isa = _NSConcreteGlobalBlock;
    global_blk.flags = (1 << 28);
    assert(objc_retain((id)&global_blk) == (id)&global_blk);
    objc_release((id)&global_blk);

    Class trackedCls = op_objc_register_swift_class("TrackedObj", NULL, 0);
    op_objc_add_method(trackedCls, "dealloc", "v@:", (IMP)tracked_dealloc, false);
    id trackedTarget = class_createInstance(trackedCls, 0);

    /* BYREF_CALLER (128) assign/dispose must not retain or release the object */
    id byrefSlot = nil;
    _Block_object_assign(&byrefSlot, trackedTarget, 3 | 128);
    assert(byrefSlot == trackedTarget);
    _Block_object_dispose(byrefSlot, 3 | 128);
    assert(g_dealloc_count == 0);

    /* B1: objc_retain(stackBlock) returns stackBlock unchanged (no relocation / no leak),
       while objc_setAssociatedObject(..., OBJC_ASSOCIATION_COPY) and objc_retainBlock promote stack blocks to heap.
       m1: inside d2->dispose during _Block_release, a __weak reference to the releasing block is ALREADY nil! */
    struct test_weak_block stack_blk;
    memset(&stack_blk, 0, sizeof(stack_blk));
    stack_blk.isa = _NSConcreteStackBlock;
    stack_blk.flags = (1 << 25);
    stack_blk.descriptor = &g_weak_block_desc.d1;
    stack_blk.weak_captured = trackedTarget;

    assert(objc_retain((id)&stack_blk) == (id)&stack_blk);
    objc_release((id)&stack_blk);
    assert(g_block_dispose_count == 0);

    static const char kAssocBlockKey = 0;
    objc_setAssociatedObject(trackedTarget, &kAssocBlockKey, (id)&stack_blk, OBJC_ASSOCIATION_COPY);
    id assoc_blk = objc_getAssociatedObject(trackedTarget, &kAssocBlockKey);
    assert(assoc_blk != nil);
    assert(assoc_blk != (id)&stack_blk);
    assert(assoc_blk->isa == (Class)_NSConcreteMallocBlock);
    objc_setAssociatedObject(trackedTarget, &kAssocBlockKey, nil, OBJC_ASSOCIATION_ASSIGN);
    assert(g_block_dispose_count == 1);

    id heap_blk = objc_retainBlock((id)&stack_blk);
    assert(heap_blk != (id)&stack_blk);
    assert(heap_blk->isa == (Class)_NSConcreteMallocBlock);
    assert(objc_retain(heap_blk) == heap_blk);
    objc_initWeak(&g_weak_to_disposing_block, heap_blk);
    assert(g_weak_to_disposing_block == heap_blk);
    g_weak_was_zero_in_dispose = 0;
    objc_release(heap_blk);
    assert(g_block_dispose_count == 1);
    assert(g_weak_to_disposing_block == heap_blk);
    objc_release(heap_blk);
    assert(g_block_dispose_count == 2);
    assert(g_weak_was_zero_in_dispose == 1);
    assert(g_weak_to_disposing_block == nil);
    /* Disposing trackedTarget now must NOT write into freed heap_blk memory! */
    objc_release(trackedTarget);
    assert(g_dealloc_count == 1);

    Class dynCls = op_objc_register_swift_class("DynResolver", NULL, 0);
    op_objc_add_method(dynCls, "resolveInstanceMethod:", "c@::", (IMP)dynamic_resolve_instance_method, true);
    id dynObj = class_createInstance(dynCls, 0);
    int32_t ans = op_objc_send_i32(dynObj, sel_registerName("dynamicAnswer"));
    assert(ans == 77);

    Class targetCls = op_objc_register_swift_class("RealTarget", NULL, 0);
    op_objc_add_method(targetCls, "forwardedValue", "i@:", (IMP)target_forwarded_value, false);
    g_forward_target = class_createInstance(targetCls, 0);

    Class proxyCls = op_objc_register_swift_class("ProxyObj", NULL, 0);
    op_objc_add_method(proxyCls, "forwardingTargetForSelector:", "@@::", (IMP)proxy_forwarding_target, false);
    id proxyObj = class_createInstance(proxyCls, 0);

    /* B2: objc_msg_lookup must NOT return forwarding target's IMP for proxyObj */
    IMP rawLookup = objc_msg_lookup(proxyObj, sel_registerName("forwardedValue"));
    assert(rawLookup != (IMP)target_forwarded_value);

    int32_t fwdVal = op_objc_send_i32(proxyObj, sel_registerName("forwardedValue"));
    assert(fwdVal == 999);
    assert(g_last_target_self == g_forward_target);

    id recv = proxyObj;
    struct objc_slot *slot = objc_msg_lookup_sender(&recv, sel_registerName("forwardedValue"), nil);
    assert(recv == g_forward_target);
    assert(slot && slot->method == (IMP)target_forwarded_value);

    assert(op_objc_add_observer(dynObj, proxyObj, "score", test_kvo_cb, (void *)0x1234));
    op_objc_notify_keypath(dynObj, "score", nil, g_forward_target);
    assert(g_kvo_fires == 1);
    assert(strcmp(g_kvo_last_key, "score") == 0);
    assert(op_objc_remove_observer(dynObj, proxyObj, "score"));
    op_objc_notify_keypath(dynObj, "score", nil, g_forward_target);
    assert(g_kvo_fires == 1);

    /* M1: ObjC selector KVO receives an immortal interned NSConstantString keypath that survives
       return + stack buffer overwrite, AND responds to [keyPath copy] returning non-nil! */
    Class kvoObsCls = op_objc_register_swift_class("ObjCKvoObserver", NULL, 0);
    op_objc_add_method(kvoObsCls, "observeValueForKeyPath:ofObject:change:context:", "v@:@@@^v", (IMP)objc_kvo_observe_imp, false);
    id kvoObs = class_createInstance(kvoObsCls, 0);
    assert(op_objc_add_observer(dynObj, kvoObs, "health", NULL, NULL));
    {
        char stack_keybuf[16];
        strcpy(stack_keybuf, "health");
        op_objc_notify_keypath(dynObj, stack_keybuf, nil, g_forward_target);
        memset(stack_keybuf, 'X', sizeof(stack_keybuf) - 1);
        stack_keybuf[sizeof(stack_keybuf) - 1] = '\\0';
    }
    assert(g_objc_kvo_calls == 1);
    assert(strcmp(g_objc_kvo_keybuf, "health") == 0);
    assert(g_objc_kvo_saved_keypath != nil);
    assert(g_objc_kvo_copied_keypath != nil);
    {
        size_t saved_len = 0, copied_len = 0;
        const char *saved_utf8 = op_objc_constant_string_utf8(g_objc_kvo_saved_keypath, &saved_len);
        const char *copied_utf8 = op_objc_constant_string_utf8(g_objc_kvo_copied_keypath, &copied_len);
        assert(saved_utf8 != NULL && saved_len == 6 && strcmp(saved_utf8, "health") == 0);
        assert(copied_utf8 != NULL && copied_len == 6 && strcmp(copied_utf8, "health") == 0);
    }
    assert(op_objc_remove_observer(dynObj, kvoObs, "health"));

    /* B2: Re-entrant observer removal skips removed observer cleanly */
    id remObs1 = class_createInstance(kvoObsCls, 0);
    id remObs2 = class_createInstance(kvoObsCls, 0);
    g_reentrant_second_obs = remObs2;
    /* Add remObs2 first so remObs1 is prepended at head and fires first */
    assert(op_objc_add_observer(dynObj, remObs2, "pulse", reentrant_second_cb, NULL));
    assert(op_objc_add_observer(dynObj, remObs1, "pulse", reentrant_removing_cb, NULL));
    op_objc_notify_keypath(dynObj, "pulse", nil, nil);
    assert(g_reentrant_second_fires == 0);
    objc_release(remObs1);
    objc_release(remObs2);
    objc_release(kvoObs);

    assert(op_objc_add_observer(dynObj, proxyObj, "title", test_kvo_cb, (void *)0x1234));
    object_dispose(proxyObj);
    op_objc_notify_keypath(dynObj, "title", nil, nil);
    assert(g_kvo_fires == 1);
    object_dispose(dynObj);
    object_dispose(g_forward_target);

    printf("OBJC_HARDENING_OK\\n");
    return 0;
}
`,
        'utf8'
      );

      execFileSync('clang', ['-Wall', '-Wextra', '-I', includeDir, runtimeC, harnessC, '-o', binPath], {
        stdio: 'pipe',
      });
      const out = execFileSync(binPath, { encoding: 'utf8' });
      expect(out.trim()).toBe('OBJC_HARDENING_OK');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
