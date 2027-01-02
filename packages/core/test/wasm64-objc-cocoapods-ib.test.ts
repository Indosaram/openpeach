import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WasmPointerMarshaller } from '../src/swiftwasm-runtime.ts';
import {
  OBJC_DEAD_STRIP_PRESERVE_SYMBOLS,
  buildUnifiedNativeObjCPlan,
  resolveSwiftWasmTarget,
} from '../src/swiftwasm-builder.ts';
import {
  parsePodfile,
  parsePodfileLock,
  parsePodspec,
  resolveCocoaPodsProject,
} from '../src/cocoapods-resolver.ts';
import {
  InterfaceBuilderCompileError,
  compileInterfaceBuilderToSwift,
  parseInterfaceBuilderXml,
} from '../src/ib-compiler.ts';

describe('Epic 3.2: wasm64 Pointer Marshalling, Unified Swift+ObjC+C++, CocoaPods & Storyboard/XIB', () => {
  test('WasmPointerMarshaller handles wasm64 bigint pointers within 4 GiB host window and rejects out-of-window pointers', () => {
    const m64 = new WasmPointerMarshaller(64);
    expect(m64.toHostOffset(0x1000n)).toBe(0x1000);
    expect(m64.fromHostOffset(0x2000)).toBe(0x2000n);
    expect(() => m64.toHostOffset(1n << 40n)).toThrow(RangeError);

    const mem = new WebAssembly.Memory({ initial: 1 });
    const bytes = new TextEncoder().encode('hello wasm64');
    new Uint8Array(mem.buffer, 64, bytes.length).set(bytes);
    expect(m64.readUtf8(mem, 64n, BigInt(bytes.length))).toBe('hello wasm64');

    const detected = WasmPointerMarshaller.detectFromExports({
      openpeach_pointer_bits: () => 64n,
    } as unknown as WebAssembly.Exports);
    expect(detected.pointerBits).toBe(64);

    // Target resolution falls back cleanly to wasm32 when wasm64 SDK isn't installed
    const target = resolveSwiftWasmTarget({ preferWasm64: true });
    expect(['wasm64-unknown-wasip1', 'wasm32-unknown-wasip1']).toContain(target.targetTriple);
  });

  test('buildUnifiedNativeObjCPlan discovers mixed .m/.mm/.c/.cpp sources, attaches GNUstep 1.9 ObjCRuntime & dead-strip symbol preserve flags', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-mixed-objc-'));
    try {
      writeFileSync(join(dir, 'Greeter.m'), '#import <objc/runtime.h>\nint greet_objc(void) { return 42; }\n');
      writeFileSync(join(dir, 'Bridge.mm'), 'extern "C" int bridge_mm(void) { return 7; }\n');
      writeFileSync(join(dir, 'FastMath.cpp'), 'extern "C" int fast_add(int a, int b) { return a + b; }\n');
      writeFileSync(join(dir, 'Helper.c'), 'int helper_c(void) { return 1; }\n');

      const plan = buildUnifiedNativeObjCPlan(dir, { targetTriple: 'wasm32-unknown-wasip1' });
      expect(plan.objcFiles).toHaveLength(2);
      expect(plan.cFiles).toHaveLength(1);
      expect(plan.cppFiles).toHaveLength(1);

      // Includes GNUstep 1.9 ARC + Blocks flags and ObjCRuntime/objc_runtime.c
      const objcInv = plan.compileInvocations.find((i) => i.source.endsWith('Greeter.m'))!;
      expect(objcInv.args).toContain('-fobjc-runtime=gnustep-1.9');
      expect(objcInv.args).toContain('-fobjc-arc');
      expect(objcInv.args).toContain('-fblocks');

      const runtimeInv = plan.compileInvocations.find((i) => i.source.endsWith('objc_runtime.c'));
      expect(runtimeInv).toBeDefined();
      // Dead-strip is driven by the -ffunction-sections/-fdata-sections compile flags plus the
      // --gc-sections linker flag in the compiler/linker flag arrays; linkerPreserveFlags carries
      // only the bare `--undefined=<sym>` exports that keep the ObjC runtime entry points alive
      // (todo 4 corrected these from the double `-Xlinker`-wrapped form).
      expect(plan.linkerPreserveFlags.length).toBeGreaterThan(0);
      for (const flag of plan.linkerPreserveFlags) {
        expect(flag).toMatch(/^--undefined=/);
        expect(flag).not.toContain('-Xlinker');
      }
      for (const sym of OBJC_DEAD_STRIP_PRESERVE_SYMBOLS.slice(0, 3)) {
        expect(plan.linkerPreserveFlags).toContain(`--undefined=${sym}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CocoaPods resolver parses Podfile, Podfile.lock, Ruby .podspec & resolves Swift/ObjC sources + headers without Ruby/Xcode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-cocoapods-'));
    try {
      const podfileText = [
        "platform :ios, '16.0'",
        'use_frameworks!',
        "target 'DemoApp' do",
        "  pod 'MyBadgeKit', :path => './LocalPods/MyBadgeKit', :subspecs => ['Core']",
        'end',
      ].join('\n');
      const lockText = [
        'PODS:',
        '  - MyBadgeKit (1.4.2):',
        '    - MyBadgeKit/Core (= 1.4.2)',
        '  - MyBadgeKit/Core (1.4.2)',
        'DEPENDENCIES:',
        '  - MyBadgeKit (from `./LocalPods/MyBadgeKit`)',
        'EXTERNAL SOURCES:',
        '  MyBadgeKit:',
        '    :path: ./LocalPods/MyBadgeKit',
        'SPEC CHECKSUMS:',
        '  MyBadgeKit: abcdef0123456789',
        'COCOAPODS: 1.15.2',
      ].join('\n');
      const podspecText = [
        'Pod::Spec.new do |s|',
        "  s.name = 'MyBadgeKit'",
        "  s.version = '1.4.2'",
        "  s.swift_version = '5.9'",
        "  s.source_files = 'Sources/**/*.{swift,m,h}'",
        "  s.frameworks = 'UIKit', 'QuartzCore'",
        "  s.pod_target_xcconfig = { 'GCC_PREPROCESSOR_DEFINITIONS' => 'BADGE_KIT=1' }",
        'end',
      ].join('\n');

      writeFileSync(join(dir, 'Podfile'), podfileText);
      writeFileSync(join(dir, 'Podfile.lock'), lockText);
      const podSrc = join(dir, 'LocalPods', 'MyBadgeKit', 'Sources');
      mkdirSync(podSrc, { recursive: true });
      writeFileSync(join(dir, 'LocalPods', 'MyBadgeKit', 'MyBadgeKit.podspec'), podspecText);
      writeFileSync(join(podSrc, 'BadgeView.swift'), 'public struct BadgeView {}');
      writeFileSync(join(podSrc, 'BadgeHelper.m'), 'int badge_helper(void) { return 1; }');
      writeFileSync(join(podSrc, 'BadgeHelper.h'), 'int badge_helper(void);');

      const pf = parsePodfile(podfileText);
      expect(pf.useFrameworks).toBe(true);
      expect(pf.pods[0]!.subspecs).toEqual(['Core']);

      const lock = parsePodfileLock(lockText);
      expect(lock.cocoapodsVersion).toBe('1.15.2');
      expect(lock.externalSources.MyBadgeKit?.path).toBe('./LocalPods/MyBadgeKit');

      const spec = parsePodspec(podspecText);
      expect(spec.frameworks).toEqual(['UIKit', 'QuartzCore']);
      expect(spec.preprocessorDefinitions).toContain('BADGE_KIT=1');

      const resolved = resolveCocoaPodsProject(dir);
      expect(resolved.hasPodfile).toBe(true);
      expect(resolved.hasPodfileLock).toBe(true);
      expect(resolved.pods).toHaveLength(1);
      expect(resolved.swiftSources.some((f) => f.endsWith('BadgeView.swift'))).toBe(true);
      expect(resolved.objcSources.some((f) => f.endsWith('BadgeHelper.m'))).toBe(true);
      expect(resolved.frameworks).toContain('QuartzCore');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Interface Builder compiler compiles Storyboard/XIB with Auto Layout & IBOutlets to Swift UIKit and fails loudly on unsupported elements', () => {
    const storyboardXml = `<?xml version="1.0" encoding="UTF-8"?>
<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0" initialViewController="vc-home">
  <scenes>
    <scene sceneID="scene-1">
      <objects>
        <viewController id="vc-home" customClass="HomeViewController" storyboardIdentifier="HomeVC" title="Home">
          <view key="view" id="root-view">
            <rect key="frame" x="0" y="0" width="393" height="852"/>
            <color key="backgroundColor" systemColor="systemBackgroundColor"/>
            <subviews>
              <label id="lbl-title" text="Welcome to OpenPeach">
                <rect key="frame" x="20" y="100" width="353" height="32"/>
                <fontDescription key="fontDescription" pointSize="24" weight="bold"/>
                <constraints>
                  <constraint id="c-height" firstAttribute="height" constant="32"/>
                </constraints>
              </label>
              <button id="btn-go">
                <rect key="frame" x="20" y="160" width="353" height="48"/>
                <state key="normal" title="Get Started"/>
              </button>
            </subviews>
          </view>
          <connections>
            <outlet property="titleLabel" destination="lbl-title"/>
            <segue id="seg-1" identifier="showDetail" kind="show" destination="vc-detail"/>
          </connections>
        </viewController>
      </objects>
    </scene>
  </scenes>
</document>`;

    const doc = parseInterfaceBuilderXml(storyboardXml, 'Main.storyboard');
    expect(doc.kind).toBe('storyboard');
    expect(doc.initialViewControllerId).toBe('vc-home');
    expect(doc.controllers).toHaveLength(1);
    expect(doc.controllers[0]!.rootView?.subviews).toHaveLength(2);

    const swiftCode = compileInterfaceBuilderToSwift(doc);
    expect(swiftCode).toContain('public enum OpenPeachIB_Main');
    expect(swiftCode).toContain('let controller = HomeViewController()');
    expect(swiftCode).toContain('Welcome to OpenPeach');
    expect(swiftCode).toContain('setTitle("Get Started", for: .normal)');
    expect(swiftCode).toContain('heightAnchor.constraint(equalToConstant: 32).isActive = true');
    expect(swiftCode).toContain('instantiateInitialViewController()');

    // Unsupported IB element must fail loudly with file path & element name
    const badXml = `<document><scenes><scene><objects><viewController id="v1"><view id="r"><unsupportedCustomWidget id="bad"/></view></viewController></objects></scene></scenes></document>`;
    expect(() => parseInterfaceBuilderXml(badXml, 'Broken.storyboard')).toThrow(InterfaceBuilderCompileError);
    try {
      parseInterfaceBuilderXml(badXml, 'Broken.storyboard');
    } catch (err) {
      expect(err instanceof InterfaceBuilderCompileError).toBe(true);
      expect((err as InterfaceBuilderCompileError).filePath).toBe('Broken.storyboard');
      expect((err as InterfaceBuilderCompileError).elementTag).toBe('unsupportedCustomWidget');
    }
  });
});
