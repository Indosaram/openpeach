import { describe, expect, test } from 'bun:test';
import {
  COMPAT_LIBRARY_REGISTRY,
  RN_ESSENTIALS_PACKAGES,
  computeWeightedProofRollups,
  lookupLibraryCompat,
  scanPackageManifestText,
} from '../src/compat-registry.ts';

describe('Epic 2.4: 950+ RN/Expo Compatibility Registry & Weighted Proof Rollups', () => {
  test('COMPAT_LIBRARY_REGISTRY covers >= 950 unique libraries including all 14 RN Essentials and latest visual controls', () => {
    expect(COMPAT_LIBRARY_REGISTRY.length).toBeGreaterThanOrEqual(950);

    const names = new Set(COMPAT_LIBRARY_REGISTRY.map((e) => e.name.toLowerCase()));
    expect(names.size).toBe(COMPAT_LIBRARY_REGISTRY.length);

    for (const essential of RN_ESSENTIALS_PACKAGES) {
      const res = lookupLibraryCompat(essential);
      expect(res.found).toBe(true);
    }

    for (const latest of [
      '@callstack/liquid-glass',
      'expo-glass-effect',
      'expo-local-authentication',
      'react-native-context-menu-view',
      'expo-audio',
      'expo-symbols',
      'expo-system-ui',
      'react-native-nitro-modules',
      'one',
    ]) {
      const res = lookupLibraryCompat(latest);
      expect(res.found).toBe(true);
      expect(res.entry?.status).toBe('supported');
    }
  });

  test('computeWeightedProofRollups computes Essentials / Top 100 / Top 500 / Top 1k and excludes light packages from denominator', () => {
    const report = computeWeightedProofRollups();
    expect(report.totalCatalogSize).toBeGreaterThanOrEqual(950);
    expect(report.tiers.map((t) => t.tier)).toEqual(['essentials', 'top-100', 'top-500', 'top-1k']);

    const essentialsTier = report.tiers[0]!;
    expect(essentialsTier.totalEntries).toBe(14);
    expect(essentialsTier.weightedCoveragePct).toBeGreaterThan(80);

    const top1kTier = report.tiers[3]!;
    expect(top1kTier.unscoredLightCount).toBeGreaterThan(400);
    expect(top1kTier.scoredEntries + top1kTier.unscoredLightCount).toBe(top1kTier.totalEntries);
    expect(report.unscoredLightNotice).toContain('light');
  });

  test('scanPackageManifestText parses package.json and yarn.lock drop inputs cleanly', () => {
    const pkgJson = JSON.stringify({
      dependencies: {
        'react-native-reanimated': '^4.0.0',
        'expo-glass-effect': '^1.0.0',
        zustand: '^5.0.0',
        'some-internal-private-pkg': '1.0.0',
      },
    });
    const scan = scanPackageManifestText(pkgJson, 'package.json');
    expect(scan.totalDependencies).toBe(4);
    expect(scan.supportedCount).toBeGreaterThanOrEqual(2);
    expect(scan.lightCount).toBe(1);
    expect(scan.unknown.map((u) => u.name)).toEqual(['some-internal-private-pkg']);
    expect(scan.readinessPct).toBeGreaterThan(85);

    const yarnLock = `"react-native-mmkv@^3.0.0":\n  version "3.1.0"\n"zod@^3.23.0":\n  version "3.23.8"\n`;
    const lockScan = scanPackageManifestText(yarnLock, 'yarn.lock');
    expect(lockScan.totalDependencies).toBe(2);
    expect(lockScan.matched.map((m) => m.name).sort()).toEqual(['react-native-mmkv', 'zod']);
  });
});
