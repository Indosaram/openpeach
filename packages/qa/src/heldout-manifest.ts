/**
 * OpenPeach QA — held-out evaluation set (benchmarks/heldout/).
 *
 * Public open-source apps that were never used while developing the renderer, each pinned by
 * commit, with real iOS 27.2 Release-build captures. The set is split deterministically into a
 * `dev` half (may be used to diagnose generic renderer fixes) and a `test` half (only reported).
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ManifestAppV2, ManifestSimulatorConfig } from './manifest.ts';

export type HeldoutSplitName = 'dev' | 'test';

export interface HeldoutApp extends ManifestAppV2 {
  /** Check out only `subdir` (cone-mode sparse checkout) instead of the whole repository. */
  sparse: boolean;
  /** Capture PNG file names inside `baselineDir`; the first one is the launch screen. */
  captures: string[];
  /** Environment the app's own setup instructions require at bundle time (e.g. a `.env`); used for both the real build and the render. */
  buildEnv?: Record<string, string>;
}

export interface HeldoutManifest {
  schemaVersion: 1;
  simulator: Omit<ManifestSimulatorConfig, 'udid'>;
  apps: HeldoutApp[];
}

export interface HeldoutSplit {
  schemaVersion: 1;
  /** How the split was derived, so it can be recomputed from the manifest alone. */
  method: string;
  dev: string[];
  test: string[];
}

export function loadHeldoutManifest(manifestPath: string): HeldoutManifest {
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as HeldoutManifest;
  if (parsed.schemaVersion !== 1) {
    throw new Error(`${manifestPath}: unsupported held-out manifest schemaVersion ${String(parsed.schemaVersion)}`);
  }
  const ids = new Set<string>();
  for (const app of parsed.apps) {
    if (ids.has(app.id)) throw new Error(`${manifestPath}: duplicate app id "${app.id}"`);
    ids.add(app.id);
    if (!/^[0-9a-f]{40}$/.test(app.commitSha)) {
      throw new Error(`${manifestPath}: app "${app.id}" is not pinned to a full commit sha`);
    }
    if (app.captures.length === 0) throw new Error(`${manifestPath}: app "${app.id}" lists no captures`);
  }
  return parsed;
}

export const HELDOUT_SPLIT_METHOD =
  'Within each platform (rn+expo, swiftui) apps are sorted by sha256(id); even positions go to dev, odd to test.';

/**
 * Deterministic half split, stratified by platform family so both halves mix RN/Expo and SwiftUI.
 * Depends only on the app ids, never on renderer results.
 */
export function computeHeldoutSplit(apps: readonly Pick<HeldoutApp, 'id' | 'platform'>[]): HeldoutSplit {
  const dev: string[] = [];
  const test: string[] = [];
  const families = [
    apps.filter((a) => a.platform !== 'swiftui'),
    apps.filter((a) => a.platform === 'swiftui'),
  ];
  for (const family of families) {
    const ordered = family
      .map((a) => ({ id: a.id, key: new Bun.CryptoHasher('sha256').update(a.id).digest('hex') }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    ordered.forEach((a, i) => (i % 2 === 0 ? dev : test).push(a.id));
  }
  return { schemaVersion: 1, method: HELDOUT_SPLIT_METHOD, dev: dev.sort(), test: test.sort() };
}

export function loadHeldoutSplit(splitPath: string): HeldoutSplit {
  return JSON.parse(fs.readFileSync(splitPath, 'utf8')) as HeldoutSplit;
}

export function heldoutCapturePath(repoRoot: string, app: HeldoutApp, capture: string): string {
  return path.join(repoRoot, app.baselineDir, capture);
}
