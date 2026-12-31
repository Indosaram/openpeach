import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkIosInterfaceParity } from '../../../scripts/check-ios-interface-parity.ts';

describe('Epic 3.3: iOS SDK Interface Parity Checker & Proof Corpus', () => {
  test('checkIosInterfaceParity scans OpenPeachSDK modules including CoreData, CoreImage, Contacts, simd, Vision, MapKit', () => {
    const report = checkIosInterfaceParity();
    expect(report.moduleCount).toBeGreaterThanOrEqual(45);
    expect(report.totalDeclarations).toBeGreaterThan(500);

    const names = new Set(report.modules.map((m) => m.module));
    for (const mod of ['CoreData', 'CoreImage', 'Contacts', 'simd', 'Vision', 'MapKit', 'Accelerate', 'SwiftUI', 'UIKit']) {
      expect(names.has(mod)).toBe(true);
    }
  });

  test('proof-corpus.json enforces 30-day freshness rule and <1.0% pixel diff across >= 12 verified OSS apps', () => {
    const corpus = JSON.parse(
      readFileSync(join(import.meta.dir, '../../../benchmarks/proof-corpus.json'), 'utf8')
    ) as {
      freshnessPolicyDays: number;
      diffThresholdPct: number;
      apps: Array<{ id: string; diffPct: number; verifiedAt: string; status: string }>;
    };

    expect(corpus.freshnessPolicyDays).toBe(30);
    expect(corpus.diffThresholdPct).toBe(1.0);
    expect(corpus.apps.length).toBeGreaterThanOrEqual(12);
    for (const app of corpus.apps) {
      expect(app.diffPct).toBeLessThan(corpus.diffThresholdPct);
      expect(app.status).toBe('verified');
      expect(Number.isFinite(Date.parse(app.verifiedAt))).toBe(true);
    }
  });
});
