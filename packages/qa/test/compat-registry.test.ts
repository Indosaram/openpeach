import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadOpenPeachConfig,
  resolvePackageNativeStub,
} from '../../core/src/openpeach-config.ts';
import {
  COMPAT_LIBRARY_REGISTRY,
  RN_ESSENTIALS_PACKAGES,
  computeEssentialsCoveragePct,
  discoverStubPackages,
  generateSuggestedConfigSnippet,
  lookupLibraryCompat,
  scanNativeApiReach,
} from '../src/compat-registry.ts';
import {
  formatCompatReport,
  formatLibraryCompatLookup,
  runCompatCommand,
  scanProjectCompat,
} from '../../cli/src/commands/doctor.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('compat-registry catalog', () => {
  test('contains 120+ unique, well-formed libraries covering RN Essentials, Expo, Swift, and Android', () => {
    expect(COMPAT_LIBRARY_REGISTRY.length).toBeGreaterThanOrEqual(120);

    const names = new Set<string>();
    const validPlatforms = new Set(['rn', 'ios', 'android', 'cross']);
    const validStatuses = new Set(['supported', 'partial', 'light', 'unsupported']);

    for (const entry of COMPAT_LIBRARY_REGISTRY) {
      expect(names.has(entry.name)).toBe(false);
      names.add(entry.name);
      expect(validPlatforms.has(entry.platform)).toBe(true);
      expect(validStatuses.has(entry.status)).toBe(true);
      expect(entry.implementationPct).toBeGreaterThanOrEqual(0);
      expect(entry.implementationPct).toBeLessThanOrEqual(100);
      expect(typeof entry.visualProof).toBe('boolean');
      expect(entry.category.length).toBeGreaterThan(0);
    }

    // Verify all 14 RN Essentials exist and are tagged essential
    expect(RN_ESSENTIALS_PACKAGES.length).toBe(14);
    for (const pkg of RN_ESSENTIALS_PACKAGES) {
      const res = lookupLibraryCompat(pkg);
      expect(res.found).toBe(true);
      expect(res.entry?.essential).toBe(true);
    }
    expect(computeEssentialsCoveragePct()).toBeGreaterThanOrEqual(80);

    // Verify breadth per ecosystem
    const expoModules = COMPAT_LIBRARY_REGISTRY.filter((e) => e.name.startsWith('expo-'));
    const swiftFrameworks = COMPAT_LIBRARY_REGISTRY.filter((e) => e.platform === 'ios');
    const androidLibs = COMPAT_LIBRARY_REGISTRY.filter((e) => e.platform === 'android');
    expect(expoModules.length).toBeGreaterThanOrEqual(40);
    expect(swiftFrameworks.length).toBeGreaterThanOrEqual(35);
    expect(androidLibs.length).toBeGreaterThanOrEqual(20);
  });

  test('lookupLibraryCompat resolves exact, alias, prefix, and unknown queries', () => {
    const reanimated = lookupLibraryCompat('react-native-reanimated');
    expect(reanimated.found).toBe(true);
    expect(reanimated.matchedBy).toBe('exact');
    expect(reanimated.entry?.status).toBe('supported');
    expect(reanimated.entry?.visualProof).toBe(true);

    const skiaAlias = lookupLibraryCompat('@shopify/react-native-skia');
    expect(skiaAlias.found).toBe(true);
    expect(skiaAlias.matchedBy).toBe('alias');
    expect(skiaAlias.entry?.name).toBe('react-native-skia');

    const composePrefix = lookupLibraryCompat('androidx.compose.material3.Button');
    expect(composePrefix.found).toBe(true);
    expect(composePrefix.matchedBy).toBe('prefix');
    expect(composePrefix.entry?.name).toBe('androidx.compose.material3');

    const unknown = lookupLibraryCompat('react-native-super-obscure-camera-xyz');
    expect(unknown.found).toBe(false);
    expect(unknown.related.length).toBeGreaterThan(0);

    const formatted = formatLibraryCompatLookup(reanimated, { verbose: true });
    expect(formatted).toContain('react-native-reanimated');
    expect(formatted).toContain('SUPPORTED');
  });
});

describe('scanNativeApiReach & stub codegen', () => {
  test('extracts JS/TS native bridge calls, Swift imports, and Expo Swift module names', () => {
    const dir = makeTempDir('openpeach-reach-');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'reach-demo',
        dependencies: {
          react: '^18.2.0',
          'react-native': '0.76.0',
          'openpeach-stub-acme-pay': '^1.0.0',
        },
      })
    );

    // Also install a second stub in node_modules with custom metadata
    const nmStubDir = path.join(dir, 'node_modules', 'peach-stub-biometric-vault');
    fs.mkdirSync(nmStubDir, { recursive: true });
    fs.writeFileSync(
      path.join(nmStubDir, 'package.json'),
      JSON.stringify({
        name: 'peach-stub-biometric-vault',
        version: '0.2.1',
        openpeachStub: { target: 'BiometricVaultModule' },
      })
    );

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'NativeBridge.tsx'),
      `
import React from 'react';
import { TurboModuleRegistry, NativeModules, requireNativeComponent } from 'react-native';
import { requireNativeModule, requireNativeView } from 'expo-modules-core';
import codegenNativeComponent from 'react-native/Libraries/Utilities/codegenNativeComponent';

const turbo = TurboModuleRegistry.get('QuantumCryptoTurbo');
const enforced = TurboModuleRegistry.getEnforcing<any>('BiometricVaultModule');
const legacy = NativeModules.AcmePay;
const bracket = NativeModules['LegacyBluetooth'];
const { PrinterSpooler } = NativeModules;
const expoMod = requireNativeModule('ExpoThermalPrinter');
const MapPinView = requireNativeComponent('CustomMapPinView');
const CardReader = requireNativeView('StripeTerminal', 'CardReaderView');
const FabricCard = codegenNativeComponent('CustomFabricCardView');

export function LegacyBanner(props: { title?: string }) {
  return <div ref="legacyBannerRef">{props.title}</div>;
}
LegacyBanner.defaultProps = { title: 'Hi' };
class OldProvider extends React.Component {
  static childContextTypes = {};
  getChildContext() { return {}; }
  render() { return this.refs.inner; }
}
`
    );

    fs.mkdirSync(path.join(dir, 'ios'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'ios', 'StripeTerminalModule.swift'),
      `
import SwiftUI
import ARKit
import ExpoModulesCore

public class StripeTerminalModule: Module {
  public func definition() -> ModuleDefinition {
    Name("StripeTerminalNative")
  }
}
`
    );

    const stubs = discoverStubPackages(dir);
    expect(stubs.map((s) => s.packageName)).toEqual([
      'openpeach-stub-acme-pay',
      'peach-stub-biometric-vault',
    ]);
    for (const s of stubs) {
      expect(s.answeredByStub).toBe(true);
      expect(s.thirdParty).toBe(true);
    }

    const report = scanNativeApiReach(dir);
    expect(report.filesScanned).toBe(2);

    // Verify all JS/TS call kinds were captured
    const byKind = new Map(report.calls.map((c) => [`${c.kind}:${c.moduleName}`, c]));
    expect(byKind.has('turbo-module:QuantumCryptoTurbo')).toBe(true);
    expect(byKind.has('turbo-module:BiometricVaultModule')).toBe(true);
    expect(byKind.has('native-module:AcmePay')).toBe(true);
    expect(byKind.has('native-module:LegacyBluetooth')).toBe(true);
    expect(byKind.has('native-module:PrinterSpooler')).toBe(true);
    expect(byKind.has('expo-native-module:ExpoThermalPrinter')).toBe(true);
    expect(byKind.has('native-component:CustomMapPinView')).toBe(true);
    expect(byKind.has('expo-native-view:StripeTerminal')).toBe(true);
    expect(byKind.get('expo-native-view:StripeTerminal')?.viewName).toBe('CardReaderView');
    expect(byKind.has('codegen-native-component:CustomFabricCardView')).toBe(true);

    // Verify Swift imports and Expo Swift Name("...")
    expect(report.swiftImports.map((s) => s.moduleName)).toContain('SwiftUI');
    expect(report.swiftImports.map((s) => s.moduleName)).toContain('ARKit');
    expect(report.expoSwiftModules.map((m) => m.moduleName)).toContain('StripeTerminalNative');

    // Verify stubbed modules are marked answeredByStub + thirdParty and excluded from unknownNative
    const acmeCall = byKind.get('native-module:AcmePay');
    expect(acmeCall?.status).toBe('stubbed');
    expect(acmeCall?.answeredByStub).toBe(true);
    expect(acmeCall?.thirdParty).toBe(true);

    const vaultCall = byKind.get('turbo-module:BiometricVaultModule');
    expect(vaultCall?.status).toBe('stubbed');
    expect(vaultCall?.stubPackage).toBe('peach-stub-biometric-vault');

    const unknownNames = report.unknownNative.map((u) => u.name);
    expect(unknownNames).toContain('QuantumCryptoTurbo');
    expect(unknownNames).toContain('LegacyBluetooth');
    expect(unknownNames).toContain('CustomMapPinView');
    expect(unknownNames).toContain('StripeTerminal');
    expect(unknownNames).not.toContain('AcmePay');
    expect(unknownNames).not.toContain('BiometricVaultModule');

    // Verify React 18 vs 19 warning detects version + defaultProps + string-ref + legacy-context
    expect(report.reactVersionWarning).toBeDefined();
    expect(report.reactVersionWarning?.majorVersion).toBe(18);
    expect(report.reactVersionWarning?.severity).toBe('warn');
    const issueKinds = new Set(report.reactVersionWarning?.issues.map((i) => i.kind));
    expect(issueKinds.has('react-version')).toBe(true);
    expect(issueKinds.has('defaultProps')).toBe(true);
    expect(issueKinds.has('string-ref')).toBe(true);
    expect(issueKinds.has('legacy-context')).toBe(true);

    // Verify generated openpeach.config.ts snippet conforms to OpenPeachConfig schema
    expect(report.suggestedConfigSnippet).toBeDefined();
    expect(report.suggestedConfigSnippet).toContain('export default');
    expect(report.suggestedConfigSnippet).toContain('packages:');
    expect(report.suggestedConfigSnippet).toContain('modules:');
    expect(report.suggestedConfigSnippet).toContain('QuantumCryptoTurbo');
    expect(report.suggestedConfigSnippet).toContain('views:');
    expect(report.suggestedConfigSnippet).toContain('"StripeTerminal"');
    expect(report.suggestedConfigSnippet).toContain('"CardReaderView": \'noop\'');
    expect(report.suggestedConfigSnippet).not.toContain('nativeModules:');
    expect(report.suggestedConfigSnippet).not.toContain('nativeViews:');
  });

  test('P0-5: generateSuggestedConfigSnippet emits valid OpenPeachConfig that round-trips through loadOpenPeachConfig', async () => {
    const snippet = generateSuggestedConfigSnippet([
      { name: 'CustomPay', kind: 'module', occurrences: 2, files: ['src/pay.ts'] },
      { name: 'CustomSDK', kind: 'view', viewName: 'ScannerView', occurrences: 1, files: ['src/scan.tsx'] },
    ]);
    expect(snippet).toContain('packages:');
    expect(snippet).toContain('"CustomPay": {');
    expect(snippet).toContain('"CustomSDK": {');
    expect(snippet).toContain('"ScannerView": \'noop\'');

    const dir = makeTempDir('openpeach-snippet-rt-');
    fs.writeFileSync(path.join(dir, 'openpeach.config.ts'), `${snippet}\n`, 'utf8');
    const loaded = await loadOpenPeachConfig(dir);
    expect(resolvePackageNativeStub('CustomPay', 'module', 'CustomPay', loaded)?.stubKind).toBe(
      'noop'
    );
    expect(resolvePackageNativeStub('CustomSDK', 'view', 'ScannerView', loaded)?.stubKind).toBe(
      'noop'
    );
  });

  test('P1-9: matchStubPackage avoids loose substring false positives, reads openpeach/peach metadata, and preserves strings in comment stripping', () => {
    const dir = makeTempDir('openpeach-stub-precision-');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'stub-precision-app',
        dependencies: {
          'openpeach-stub-io': '^1.0.0',
          '@openpeach/stub-stripe-terminal': '^1.0.0',
        },
      })
    );
    const metaStubDir = path.join(dir, 'node_modules', 'openpeach-stub-camera-kit');
    fs.mkdirSync(metaStubDir, { recursive: true });
    fs.writeFileSync(
      path.join(metaStubDir, 'package.json'),
      JSON.stringify({
        name: 'openpeach-stub-camera-kit',
        version: '1.0.0',
        openpeach: { target: 'VisionCameraNative' },
      })
    );

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'App.ts'),
      `
import { TurboModuleRegistry, NativeModules } from 'react-native';
const url = "https://example.com/path/*not-comment*/";
const tmpl = \`https://cdn.example.com//keep\`;
// NativeModules.CommentedOutModule
/* NativeModules.BlockCommentedModule */
const bio = TurboModuleRegistry.get('BiometricVault');
const stripe = TurboModuleRegistry.get('StripeTerminal');
const cam = TurboModuleRegistry.get('VisionCameraNative');
const afterUrl = NativeModules.RealAfterUrl;
`
    );

    const report = scanNativeApiReach(dir);
    const byName = new Map(report.calls.map((c) => [c.moduleName, c]));

    // `openpeach-stub-io` must NOT loosely match `BiometricVault`
    expect(byName.get('BiometricVault')?.status).toBe('unknown');
    // `@openpeach/stub-stripe-terminal` matches `StripeTerminal`
    expect(byName.get('StripeTerminal')?.status).toBe('stubbed');
    // `pkgJson.openpeach.target` matches `VisionCameraNative`
    expect(byName.get('VisionCameraNative')?.status).toBe('stubbed');
    // Commented-out modules ignored; code after string literal containing `//` and `/*` still scanned
    expect(byName.has('CommentedOutModule')).toBe(false);
    expect(byName.has('BlockCommentedModule')).toBe(false);
    expect(byName.has('RealAfterUrl')).toBe(true);
  });

  test('integrates cleanly with doctor.ts scanProjectCompat, formatCompatReport --verbose, and runCompatCommand', async () => {
    const dir = makeTempDir('openpeach-doctor-enriched-');
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'enriched-compat-app',
        dependencies: {
          react: '18.3.1',
          'react-native': '0.76.5',
          'react-native-reanimated': '^3.16.0',
          'react-native-safe-area-context': '^4.12.0',
          'react-native-vision-camera': '^4.5.0',
          'openpeach-stub-custom-pay': '^1.0.0',
        },
      })
    );
    fs.writeFileSync(
      path.join(dir, 'App.tsx'),
      `
import React from 'react';
import { TurboModuleRegistry } from 'react-native';
const mod = TurboModuleRegistry.getEnforcing('MyCustomNativeScanner');
export function App() { return null; }
App.defaultProps = {};
`
    );

    const report = scanProjectCompat(dir);
    expect(report.framework).toBe('react-native');
    expect(report.essentialsCoveragePct).toBeGreaterThan(0);
    expect(report.registryMatches && report.registryMatches.length).toBeGreaterThanOrEqual(3);
    expect(report.discoveredNativeCalls?.some((c) => c.moduleName === 'MyCustomNativeScanner')).toBe(true);
    expect(report.stubPackages?.some((s) => s.packageName === 'openpeach-stub-custom-pay')).toBe(true);
    expect(report.reactVersionWarning?.majorVersion).toBe(18);
    expect(report.suggestedConfigSnippet).toContain('MyCustomNativeScanner');

    const verboseText = formatCompatReport(report, { verbose: true });
    expect(verboseText).toContain('[SUGGESTED openpeach.config.ts STUBS]');
    expect(verboseText).toContain('[REACT COMPAT WARNING]');
    expect(verboseText).toContain('[NATIVE API REACH]');
    expect(verboseText).toContain('[STUB PACKAGES]');
    expect(verboseText).toContain('MyCustomNativeScanner');

    // Verify runCompatCommand single-package lookup and --app/--source flags
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...a: unknown[]) => logs.push(a.map(String).join(' '));
    try {
      const codePkg = await runCompatCommand(['react-native-reanimated', '--json']);
      expect(codePkg).toBe(0);
      const pkgOut = JSON.parse(logs.join('\n')) as { ok: boolean; mode: string; entry: { name: string } };
      expect(pkgOut.ok).toBe(true);
      expect(pkgOut.mode).toBe('library');
      expect(pkgOut.entry.name).toBe('react-native-reanimated');

      logs.length = 0;
      const codeApp = await runCompatCommand(['--app', dir, '--source', 'App.tsx', '--json']);
      expect(codeApp).toBe(0);
      const appOut = JSON.parse(logs.join('\n')) as { filesScanned: number; suggestedConfigSnippet?: string };
      expect(appOut.filesScanned).toBe(1);
      expect(appOut.suggestedConfigSnippet).toContain('MyCustomNativeScanner');
    } finally {
      console.log = origLog;
    }
  });
});
