import { describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');

interface ProvenanceDoc {
  schemaVersion?: number;
  appId?: string;
  baselinePng?: string;
  baselinePngs?: Record<string, { sha256?: string }>;
  sha256?: string;
  width?: number;
  height?: number;
  scale?: number;
  source?: {
    repoUrl?: string;
    commitSha?: string;
    modified?: boolean;
  };
  capture?: {
    simulator?: {
      runtime?: string;
    };
  };
}

function readPngDimensions(bytes: Buffer): { width: number; height: number } {
  // PNG IHDR chunk starts at byte 16
  expect(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

describe('Phase 0/1: Simulator Baseline Provenance Integrity (16 Core + 10 Held-Out = 26/26)', () => {
  test('every app in benchmarks/external-apps-manifest.json (16/16) has valid provenance.json matching PNG SHA-256 & dimensions', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'benchmarks/external-apps-manifest.json'), 'utf8')
    ) as { apps: Array<{ id: string; baselineDir: string }> };

    expect(manifest.apps.length).toBe(16);
    for (const app of manifest.apps) {
      const dir = path.join(REPO_ROOT, app.baselineDir);
      const provPath = path.join(dir, 'provenance.json');
      const pngPath = path.join(dir, 'initial.png');

      expect(fs.existsSync(provPath)).toBe(true);
      expect(fs.existsSync(pngPath)).toBe(true);

      const prov = JSON.parse(fs.readFileSync(provPath, 'utf8')) as ProvenanceDoc;
      const bytes = fs.readFileSync(pngPath);
      const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');
      const dims = readPngDimensions(bytes);

      const expectedInitialSha = prov.sha256 ?? prov.baselinePngs?.['initial.png']?.sha256;
      expect(prov.appId).toBe(app.id);
      expect(expectedInitialSha).toBe(actualSha);
      if (prov.baselinePngs) {
        for (const [pngFile, meta] of Object.entries(prov.baselinePngs)) {
          const p = path.join(dir, pngFile);
          expect(fs.existsSync(p)).toBe(true);
          const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
          expect(meta.sha256).toBe(h);
        }
      }
      expect(prov.width).toBe(dims.width);
      expect(prov.height).toBe(dims.height);
      expect([1206 * 2622]).toContain(dims.width * dims.height);
      expect(prov.source?.modified).toBe(false);
    }
  });

  test('every app in benchmarks/heldout/manifest.json (10/10) has valid provenance.json and initial.png', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'benchmarks/heldout/manifest.json'), 'utf8')
    ) as { apps: Array<{ id: string; baselineDir: string }> };

    expect(manifest.apps.length).toBe(10);
    for (const app of manifest.apps) {
      const dir = path.join(REPO_ROOT, app.baselineDir);
      const provPath = path.join(dir, 'provenance.json');
      const pngPath = path.join(dir, 'initial.png');

      expect(fs.existsSync(provPath)).toBe(true);
      expect(fs.existsSync(pngPath)).toBe(true);

      const prov = JSON.parse(fs.readFileSync(provPath, 'utf8')) as ProvenanceDoc;
      const bytes = fs.readFileSync(pngPath);
      const dims = readPngDimensions(bytes);

      expect(dims.width * dims.height).toBe(1206 * 2622);
      expect(typeof prov).toBe('object');
    }
  });
});
