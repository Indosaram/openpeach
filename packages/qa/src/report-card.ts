/**
 * OpenPeach QA — Side-by-Side Report Card Comparison & Grading Engine
 *
 * Implements `--report-card[=full|minimal]`, `test compare`, `--ios-results <dir>`,
 * and `--threshold <pct>`:
 * - Exact weighted rubric:
 *   - Test results: 40 (passes on both native iOS & OpenPeach)
 *   - Pixels: 40 (each paired screenshot RGBA diff <= threshold, default 0.5%)
 *   - Accessibility: 20 (paired a11y tree element-type/label match; redistributed
 *     proportionally across Test & Pixels when absent, e.g. saved CI iOS runs)
 * - Appearance mismatch detection (`light` vs `dark` -> `grade: null`, reason `'appearance-mismatch'`)
 * - Saved iOS results loader (Maestro output dirs + Detox `./artifacts` + Jest JSON)
 * - Self-contained `report.html` + `report.json` (full & anonymized minimal variants)
 */

import fs from 'node:fs';
import path from 'node:path';
import { compareRgbaBuffers, type IgnoreRect } from './pixel-diff.ts';
import { decodePngToRgba, encodeRgbaToPng } from './simctl-oracle.ts';
import type { A11yAuditSummary } from './a11y-auditor.ts';

export type ReportCardMode = 'full' | 'minimal' | 'self-check-only';
export type ReportAppearance = 'light' | 'dark';
export type ReportLetterGrade = 'A+' | 'A' | 'A-' | 'B+' | 'B' | 'C' | 'D' | 'F';

export interface ReportCardTestPair {
  name: string;
  iosPassed: boolean;
  openpeachPassed: boolean;
  iosDurationMs?: number;
  openpeachDurationMs?: number;
  iosError?: string;
  openpeachError?: string;
}

export interface ReportCardScreenshotPairInput {
  name: string;
  diffPercent: number;
  diffPixels?: number;
  totalPixels?: number;
  width?: number;
  height?: number;
  iosPath?: string;
  openpeachPath?: string;
  diffHeatmapPath?: string;
}

export interface AccessibilityTreeLike {
  type?: string;
  role?: string;
  testID?: string | null;
  label?: string | null;
  text?: string | null;
  value?: string;
  children?: AccessibilityTreeLike[];
}

export interface ReportCardAccessibilityPairInput {
  name: string;
  iosTree: AccessibilityTreeLike | null;
  openpeachTree: AccessibilityTreeLike | null;
}

export interface AccessibilityDeltaEntry {
  screen: string;
  kind: 'missing-in-openpeach' | 'extra-in-openpeach' | 'role-mismatch' | 'label-mismatch';
  key: string;
  iosSummary?: string;
  openpeachSummary?: string;
}

export interface AccessibilityComparisonResult {
  matchedCount: number;
  iosCount: number;
  openpeachCount: number;
  matchPercent: number;
  deltas: AccessibilityDeltaEntry[];
}

export interface ReportCardGradeInput {
  tests?: ReportCardTestPair[];
  iosAllPassed?: boolean;
  openpeachAllPassed?: boolean;
  screenshots?: ReportCardScreenshotPairInput[];
  accessibilityPairs?: ReportCardAccessibilityPairInput[];
  /** Explicit pre-computed accessibility match percentage (0..100). */
  accessibilityMatchPercent?: number;
  /** Maximum allowed pixel diff percentage (inclusive). Defaults to 0.5 (%). */
  threshold?: number;
  /** Minimum weighted score required to pass. Defaults to 80. */
  minPassScore?: number;
  appearance?: {
    ios?: ReportAppearance;
    openpeach?: ReportAppearance;
  };
}

export interface ReportCardCategoryScore {
  available: boolean;
  baseWeight: number;
  effectiveWeight: number;
  /** Category raw percentage 0..100 (or null when unavailable). */
  rawPercent: number | null;
  /** Weighted contribution 0..effectiveWeight (or 0 when unavailable). */
  weightedPoints: number;
  passedCount: number;
  totalCount: number;
}

export interface ReportCardGradeResult {
  grade: ReportLetterGrade | null;
  score: number | null;
  passed: boolean;
  reason?: 'appearance-mismatch' | 'no-data' | 'self-check-only';
  warning?: string;
  threshold: number;
  appearance?: {
    ios?: ReportAppearance;
    openpeach?: ReportAppearance;
  };
  categories: {
    tests: ReportCardCategoryScore;
    pixels: ReportCardCategoryScore;
    accessibility: ReportCardCategoryScore;
  };
  accessibilityDeltas: AccessibilityDeltaEntry[];
}

export interface SavedIosTestEntry {
  name: string;
  passed: boolean;
  durationMs?: number;
  error?: string;
}

export interface SavedIosScreenshotEntry {
  name: string;
  path: string;
  relativePath: string;
}

export interface SavedIosResults {
  sourceDir: string;
  format: 'maestro' | 'detox' | 'generic';
  appearance?: ReportAppearance;
  durationMs?: number;
  tests: SavedIosTestEntry[];
  screenshots: SavedIosScreenshotEntry[];
  accessibilityTrees: Array<{ name: string; tree: AccessibilityTreeLike }>;
}

export interface ReportCardScreenshotInput {
  name: string;
  pngPath?: string;
  pngBytes?: Uint8Array;
  rgba?: Uint8Array;
  width?: number;
  height?: number;
}

export interface ReportCardSideInput {
  tests?: SavedIosTestEntry[];
  screenshots?: ReportCardScreenshotInput[];
  accessibilityTrees?: Array<{ name: string; tree: AccessibilityTreeLike }>;
  durationMs?: number;
  appearance?: ReportAppearance;
}

export interface GenerateReportCardOptions {
  outDir: string;
  title?: string;
  mode?: ReportCardMode;
  threshold?: number;
  channelThreshold?: number;
  ignoreTopPx?: number;
  ignoreBottomPx?: number;
  ignoreRects?: IgnoreRect[];
  minPassScore?: number;
  iosResultsDir?: string;
  /** Optional saved baseline screenshot directory (used like `iosResultsDir` when grading against golden PNGs). */
  baselineDir?: string;
  ios?: ReportCardSideInput;
  openpeach: ReportCardSideInput;
  /** Optional automated WCAG 2.1 accessibility audit summary to embed in report JSON & HTML. */
  wcagAudit?: A11yAuditSummary;
  /** Optional explicit warning banner (e.g. for `self-check-only` mode). */
  warning?: string;
}

export interface ReportCardPairedScreenshotDetail {
  name: string;
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  gradedPixels?: number;
  diffPercent: number;
  ssim?: number;
  threshold: number;
  passed: boolean;
  iosPath?: string;
  openpeachPath?: string;
  diffHeatmapPath?: string;
  dimensionMismatch?: boolean;
}

export interface FullReportCardDocument {
  schemaVersion: 1;
  mode: 'full' | 'self-check-only';
  title: string;
  generatedAt: string;
  grade: ReportLetterGrade | null;
  score: number | null;
  passed: boolean;
  reason?: string;
  warning?: string;
  threshold: number;
  diffConfig?: {
    channelThreshold: number;
    ignoreTopPx: number;
    ignoreBottomPx: number;
    ignoreRectsCount: number;
  };
  timing: {
    iosDurationMs: number | null;
    openpeachDurationMs: number | null;
    speedupRatio: number | null;
  };
  appearance: {
    ios?: ReportAppearance;
    openpeach?: ReportAppearance;
  };
  categories: ReportCardGradeResult['categories'];
  tests: ReportCardTestPair[];
  screenshots: ReportCardPairedScreenshotDetail[];
  accessibilityDeltas: AccessibilityDeltaEntry[];
  wcagAudit?: A11yAuditSummary;
}

export interface MinimalReportCardSummary {
  schemaVersion: 1;
  mode: 'minimal' | 'self-check-only';
  generatedAt: string;
  grade: ReportLetterGrade | null;
  score: number | null;
  passed: boolean;
  reason?: string;
  warning?: string;
  threshold: number;
  speedupRatio: number | null;
  summary: {
    testsTotal: number;
    testsPassedBoth: number;
    screenshotsTotal: number;
    screenshotsPassed: number;
    maxDiffPercent: number | null;
    a11yAvailable: boolean;
    a11yMatchPercent: number | null;
    wcagPassed?: boolean;
    wcagViolationCount?: number;
  };
  weights: {
    tests: number;
    pixels: number;
    accessibility: number;
  };
}

export interface GeneratedReportCard {
  mode: ReportCardMode;
  gradeResult: ReportCardGradeResult;
  report: FullReportCardDocument;
  minimalSummary: MinimalReportCardSummary;
  reportJsonPath: string;
  reportHtmlPath: string;
}

export const DEFAULT_REPORT_CARD_THRESHOLD = 0.5;
export const REPORT_CARD_WEIGHTS = {
  tests: 40,
  pixels: 40,
  accessibility: 20,
} as const;

// ---------------------------------------------------------------------------
// Accessibility Tree Comparison
// ---------------------------------------------------------------------------

interface FlatA11ySignature {
  key: string;
  type: string;
  label: string;
}

function normalizeA11yType(node: AccessibilityTreeLike): string {
  const raw = (node.role ?? node.type ?? 'element').trim().toLowerCase();
  switch (raw) {
    case 'textinput':
    case 'textfield':
      return 'textbox';
    case 'toggle':
      return 'switch';
    case 'statictext':
      return 'text';
    default:
      return raw;
  }
}

function normalizeA11yLabel(node: AccessibilityTreeLike): string {
  return String(node.label ?? node.text ?? '').trim();
}

function flattenAccessibilityTree(
  root: AccessibilityTreeLike | null,
  out: FlatA11ySignature[] = []
): FlatA11ySignature[] {
  if (!root) return out;
  const type = normalizeA11yType(root);
  const label = normalizeA11yLabel(root);
  const testID = root.testID ? `#${root.testID}` : '';
  // Skip bare anonymous layout containers with no label/testID when comparing semantic elements
  const isSemantic =
    Boolean(testID) ||
    label.length > 0 ||
    (type !== 'container' && type !== 'view' && type !== 'group');

  if (isSemantic) {
    out.push({
      key: testID || `${type}:${label}`,
      type,
      label,
    });
  }
  for (const child of root.children ?? []) {
    flattenAccessibilityTree(child, out);
  }
  return out;
}

export function compareAccessibilityTrees(
  screenName: string,
  iosTree: AccessibilityTreeLike | null,
  openpeachTree: AccessibilityTreeLike | null
): AccessibilityComparisonResult {
  const iosNodes = flattenAccessibilityTree(iosTree);
  const opNodes = flattenAccessibilityTree(openpeachTree);

  if (iosNodes.length === 0 && opNodes.length === 0) {
    return { matchedCount: 0, iosCount: 0, openpeachCount: 0, matchPercent: 100, deltas: [] };
  }

  const opRemaining = [...opNodes];
  const deltas: AccessibilityDeltaEntry[] = [];
  let matchedCount = 0;

  for (const iosNode of iosNodes) {
    // 1. Exact key + type + label match
    let hitIdx = opRemaining.findIndex(
      (n) => n.key === iosNode.key && n.type === iosNode.type && n.label === iosNode.label
    );
    if (hitIdx !== -1) {
      opRemaining.splice(hitIdx, 1);
      matchedCount++;
      continue;
    }

    // 2. Same testID / key but role or label mismatch
    hitIdx = opRemaining.findIndex((n) => n.key === iosNode.key);
    if (hitIdx !== -1) {
      const other = opRemaining.splice(hitIdx, 1)[0]!;
      const kind = other.type !== iosNode.type ? 'role-mismatch' : 'label-mismatch';
      deltas.push({
        screen: screenName,
        kind,
        key: iosNode.key,
        iosSummary: `${iosNode.type} "${iosNode.label}"`,
        openpeachSummary: `${other.type} "${other.label}"`,
      });
      continue;
    }

    // 3. Same type + label (when testID differs or absent on one side)
    if (iosNode.label.length > 0) {
      hitIdx = opRemaining.findIndex(
        (n) => n.type === iosNode.type && n.label === iosNode.label
      );
      if (hitIdx !== -1) {
        opRemaining.splice(hitIdx, 1);
        matchedCount++;
        continue;
      }
    }

    deltas.push({
      screen: screenName,
      kind: 'missing-in-openpeach',
      key: iosNode.key,
      iosSummary: `${iosNode.type} "${iosNode.label}"`,
    });
  }

  for (const extra of opRemaining) {
    deltas.push({
      screen: screenName,
      kind: 'extra-in-openpeach',
      key: extra.key,
      openpeachSummary: `${extra.type} "${extra.label}"`,
    });
  }

  const denom = Math.max(iosNodes.length, opNodes.length);
  const matchPercent = denom > 0 ? Math.round((matchedCount / denom) * 10000) / 100 : 100;

  return {
    matchedCount,
    iosCount: iosNodes.length,
    openpeachCount: opNodes.length,
    matchPercent,
    deltas,
  };
}

/**
 * Infers `'light' | 'dark'` appearance from an RGBA buffer's mean BT.601 luma.
 */
export function detectAppearanceFromRgba(rgba: Uint8Array): ReportAppearance {
  if (rgba.length < 4) return 'light';
  const pixelCount = Math.floor(rgba.length / 4);
  const step = Math.max(1, Math.floor(pixelCount / 4096));
  let lumaSum = 0;
  let sampled = 0;
  for (let p = 0; p < pixelCount; p += step) {
    const o = p * 4;
    const luma = 0.299 * rgba[o]! + 0.587 * rgba[o + 1]! + 0.114 * rgba[o + 2]!;
    lumaSum += luma;
    sampled++;
  }
  const meanLuma = sampled > 0 ? lumaSum / sampled : 255;
  return meanLuma < 110 ? 'dark' : 'light';
}

// ---------------------------------------------------------------------------
// Weighted Rubric Grading (`computeReportCardGrade`)
// ---------------------------------------------------------------------------

export function scoreToLetterGrade(score: number): ReportLetterGrade {
  if (score >= 97) return 'A+';
  if (score >= 93) return 'A';
  if (score >= 90) return 'A-';
  if (score >= 87) return 'B+';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

/**
 * Computes the OpenPeach side-by-side Report Card grade.
 *
 * Weights:
 * - Test results: 40
 * - Pixels: 40 (diffPercent <= threshold, default 0.5%)
 * - Accessibility: 20 (redistributed proportionally across available categories when absent)
 *
 * If one side is `light` and the other is `dark`, returns `grade: null`, `score: null`,
 * `passed: false`, `reason: 'appearance-mismatch'`.
 */
export function computeReportCardGrade(
  input: ReportCardGradeInput
): ReportCardGradeResult {
  const threshold = input.threshold ?? DEFAULT_REPORT_CARD_THRESHOLD;
  const minPassScore = input.minPassScore ?? 80;

  // Test category
  let testsAvailable = false;
  let testsPassedCount = 0;
  let testsTotalCount = 0;
  let testsRawPercent: number | null = null;

  if (input.tests && input.tests.length > 0) {
    testsAvailable = true;
    testsTotalCount = input.tests.length;
    testsPassedCount = input.tests.filter((t) => t.iosPassed && t.openpeachPassed).length;
    testsRawPercent = (testsPassedCount / testsTotalCount) * 100;
  } else if (
    typeof input.iosAllPassed === 'boolean' &&
    typeof input.openpeachAllPassed === 'boolean'
  ) {
    testsAvailable = true;
    testsTotalCount = 1;
    testsPassedCount = input.iosAllPassed && input.openpeachAllPassed ? 1 : 0;
    testsRawPercent = testsPassedCount * 100;
  }

  // Pixels category
  let pixelsAvailable = false;
  let pixelsPassedCount = 0;
  let pixelsTotalCount = 0;
  let pixelsRawPercent: number | null = null;

  if (input.screenshots && input.screenshots.length > 0) {
    pixelsAvailable = true;
    pixelsTotalCount = input.screenshots.length;
    pixelsPassedCount = input.screenshots.filter((s) => s.diffPercent <= threshold).length;
    pixelsRawPercent = (pixelsPassedCount / pixelsTotalCount) * 100;
  }

  // Accessibility category
  let a11yAvailable = false;
  let a11yPassedCount = 0;
  let a11yTotalCount = 0;
  let a11yRawPercent: number | null = null;
  const accessibilityDeltas: AccessibilityDeltaEntry[] = [];

  if (input.accessibilityPairs && input.accessibilityPairs.length > 0) {
    a11yAvailable = true;
    let totalMatched = 0;
    let totalDenom = 0;
    for (const pair of input.accessibilityPairs) {
      const cmp = compareAccessibilityTrees(pair.name, pair.iosTree, pair.openpeachTree);
      totalMatched += cmp.matchedCount;
      totalDenom += Math.max(cmp.iosCount, cmp.openpeachCount);
      accessibilityDeltas.push(...cmp.deltas);
    }
    a11yPassedCount = totalMatched;
    a11yTotalCount = totalDenom;
    a11yRawPercent = totalDenom > 0 ? (totalMatched / totalDenom) * 100 : 100;
  } else if (typeof input.accessibilityMatchPercent === 'number') {
    a11yAvailable = true;
    a11yRawPercent = Math.max(0, Math.min(100, input.accessibilityMatchPercent));
    a11yPassedCount = Math.round(a11yRawPercent);
    a11yTotalCount = 100;
  }

  // Proportional weight redistribution across available categories
  const activeBaseSum =
    (testsAvailable ? REPORT_CARD_WEIGHTS.tests : 0) +
    (pixelsAvailable ? REPORT_CARD_WEIGHTS.pixels : 0) +
    (a11yAvailable ? REPORT_CARD_WEIGHTS.accessibility : 0);

  const effTestWeight =
    testsAvailable && activeBaseSum > 0
      ? Math.round((REPORT_CARD_WEIGHTS.tests / activeBaseSum) * 10000) / 100
      : 0;
  const effPixelWeight =
    pixelsAvailable && activeBaseSum > 0
      ? Math.round((REPORT_CARD_WEIGHTS.pixels / activeBaseSum) * 10000) / 100
      : 0;
  const effA11yWeight =
    a11yAvailable && activeBaseSum > 0
      ? Math.round((REPORT_CARD_WEIGHTS.accessibility / activeBaseSum) * 10000) / 100
      : 0;

  const testPoints =
    testsAvailable && testsRawPercent !== null ? (testsRawPercent / 100) * effTestWeight : 0;
  const pixelPoints =
    pixelsAvailable && pixelsRawPercent !== null ? (pixelsRawPercent / 100) * effPixelWeight : 0;
  const a11yPoints =
    a11yAvailable && a11yRawPercent !== null ? (a11yRawPercent / 100) * effA11yWeight : 0;

  const categories: ReportCardGradeResult['categories'] = {
    tests: {
      available: testsAvailable,
      baseWeight: REPORT_CARD_WEIGHTS.tests,
      effectiveWeight: effTestWeight,
      rawPercent: testsRawPercent !== null ? Math.round(testsRawPercent * 100) / 100 : null,
      weightedPoints: Math.round(testPoints * 100) / 100,
      passedCount: testsPassedCount,
      totalCount: testsTotalCount,
    },
    pixels: {
      available: pixelsAvailable,
      baseWeight: REPORT_CARD_WEIGHTS.pixels,
      effectiveWeight: effPixelWeight,
      rawPercent: pixelsRawPercent !== null ? Math.round(pixelsRawPercent * 100) / 100 : null,
      weightedPoints: Math.round(pixelPoints * 100) / 100,
      passedCount: pixelsPassedCount,
      totalCount: pixelsTotalCount,
    },
    accessibility: {
      available: a11yAvailable,
      baseWeight: REPORT_CARD_WEIGHTS.accessibility,
      effectiveWeight: effA11yWeight,
      rawPercent: a11yRawPercent !== null ? Math.round(a11yRawPercent * 100) / 100 : null,
      weightedPoints: Math.round(a11yPoints * 100) / 100,
      passedCount: a11yPassedCount,
      totalCount: a11yTotalCount,
    },
  };

  // Check appearance mismatch (light vs dark)
  if (
    input.appearance?.ios &&
    input.appearance?.openpeach &&
    input.appearance.ios !== input.appearance.openpeach
  ) {
    return {
      grade: null,
      score: null,
      passed: false,
      reason: 'appearance-mismatch',
      threshold,
      appearance: { ...input.appearance },
      categories,
      accessibilityDeltas,
    };
  }

  if (activeBaseSum === 0) {
    return {
      grade: null,
      score: null,
      passed: false,
      reason: 'no-data',
      threshold,
      ...(input.appearance ? { appearance: { ...input.appearance } } : {}),
      categories,
      accessibilityDeltas,
    };
  }

  const totalScore = Math.round((testPoints + pixelPoints + a11yPoints) * 100) / 100;
  const clampedScore = Math.max(0, Math.min(100, totalScore));
  const grade = scoreToLetterGrade(clampedScore);

  return {
    grade,
    score: clampedScore,
    passed: clampedScore >= minPassScore,
    threshold,
    ...(input.appearance ? { appearance: { ...input.appearance } } : {}),
    categories,
    accessibilityDeltas,
  };
}

// ---------------------------------------------------------------------------
// Saved Native iOS Results Loader (`loadSavedIosResults`)
// ---------------------------------------------------------------------------

function walkFiles(dir: string, out: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function normalizeScreenshotKey(filePath: string): string {
  return path.basename(filePath).replace(/\.png$/i, '').toLowerCase();
}

function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g,
    (full, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      switch (named) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          return full;
      }
    }
  );
}

function readXmlAttr(attrs: string, attrName: string): string | undefined {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs);
  if (!m) return undefined;
  return decodeXmlEntities(m[1] ?? m[2] ?? '');
}

function parseJUnitXmlTests(xml: string): { tests: SavedIosTestEntry[]; durationMs?: number } {
  const tests: SavedIosTestEntry[] = [];
  let totalSec = 0;

  const testcaseRegex = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gi;
  let match: RegExpExecArray | null;
  while ((match = testcaseRegex.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const inner = match[2] ?? '';
    const name = readXmlAttr(attrs, 'name') ?? `test-${tests.length + 1}`;
    const timeAttr = readXmlAttr(attrs, 'time');
    const timeSec = timeAttr !== undefined ? Number.parseFloat(timeAttr) : undefined;
    if (timeSec !== undefined && Number.isFinite(timeSec)) {
      totalSec += timeSec;
    }
    const failureMatch = /<failure\b([^>]*?)(?:\/>|>([\s\S]*?)<\/failure>)/i.exec(inner);
    const errorMatch = /<error\b([^>]*?)(?:\/>|>([\s\S]*?)<\/error>)/i.exec(inner);
    const failed = Boolean(failureMatch || errorMatch);
    const failMsgAttr = failureMatch ? readXmlAttr(failureMatch[1] ?? '', 'message') : undefined;
    const failBody = failureMatch?.[2] ? decodeXmlEntities(failureMatch[2].trim()) : undefined;
    const errMsgAttr = errorMatch ? readXmlAttr(errorMatch[1] ?? '', 'message') : undefined;
    const errBody = errorMatch?.[2] ? decodeXmlEntities(errorMatch[2].trim()) : undefined;
    const errText = failMsgAttr || failBody || errMsgAttr || errBody;

    tests.push({
      name,
      passed: !failed,
      ...(timeSec !== undefined && Number.isFinite(timeSec)
        ? { durationMs: Math.round(timeSec * 1000) }
        : {}),
      ...(failed && errText ? { error: errText } : {}),
    });
  }

  return {
    tests,
    ...(totalSec > 0 ? { durationMs: Math.round(totalSec * 1000) } : {}),
  };
}

function parseJestResultsJson(data: Record<string, unknown>): {
  tests: SavedIosTestEntry[];
  durationMs?: number;
} | null {
  if (!Array.isArray(data.testResults)) return null;
  const tests: SavedIosTestEntry[] = [];
  let totalDuration = 0;

  for (const suite of data.testResults as Array<Record<string, unknown>>) {
    if (typeof suite.startTime === 'number' && typeof suite.endTime === 'number') {
      totalDuration += Math.max(0, suite.endTime - suite.startTime);
    }
    const assertions = Array.isArray(suite.assertionResults)
      ? (suite.assertionResults as Array<Record<string, unknown>>)
      : [];
    for (const assertion of assertions) {
      const name = String(assertion.fullName ?? assertion.title ?? `test-${tests.length + 1}`);
      const status = String(assertion.status ?? '');
      const failureMessages = Array.isArray(assertion.failureMessages)
        ? assertion.failureMessages.map(String)
        : [];
      tests.push({
        name,
        passed: status === 'passed',
        ...(typeof assertion.duration === 'number' ? { durationMs: assertion.duration } : {}),
        ...(failureMessages.length > 0 ? { error: failureMessages.join('\n') } : {}),
      });
    }
  }

  return {
    tests,
    ...(totalDuration > 0 ? { durationMs: totalDuration } : {}),
  };
}

/**
 * Loads saved native iOS results from a Maestro test output directory or Detox `./artifacts`
 * directory (screenshots + optional Jest JSON, JUnit XML, a11y trees, and metadata.json).
 */
export async function loadSavedIosResults(dir: string): Promise<SavedIosResults> {
  const resolved = path.resolve(dir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`loadSavedIosResults: directory not found: ${resolved}`);
  }

  const allFiles = walkFiles(resolved);
  const screenshots: SavedIosScreenshotEntry[] = [];
  const tests: SavedIosTestEntry[] = [];
  const accessibilityTrees: Array<{ name: string; tree: AccessibilityTreeLike }> = [];
  let appearance: ReportAppearance | undefined;
  let metadataDurationMs: number | undefined;
  let xmlDurationMs: number | undefined;
  let jsonDurationMs: number | undefined;
  let format: SavedIosResults['format'] = 'generic';

  for (const filePath of allFiles) {
    const rel = path.relative(resolved, filePath).replace(/\\/g, '/');
    const base = path.basename(filePath);
    const lower = base.toLowerCase();

    if (lower.endsWith('.png')) {
      screenshots.push({
        name: base.replace(/\.png$/i, ''),
        path: filePath,
        relativePath: rel,
      });
      if (rel.includes('/') && /detox|ios\.sim/i.test(rel)) {
        format = 'detox';
      }
      continue;
    }

    if (lower.endsWith('.xml')) {
      const xml = fs.readFileSync(filePath, 'utf8');
      const parsed = parseJUnitXmlTests(xml);
      if (parsed.tests.length > 0) {
        tests.push(...parsed.tests);
        if (parsed.durationMs !== undefined) {
          xmlDurationMs = (xmlDurationMs ?? 0) + parsed.durationMs;
        }
        if (format === 'generic') format = 'maestro';
      }
      continue;
    }

    if (lower.endsWith('.json')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch {
        continue;
      }

      if (!parsed || typeof parsed !== 'object') continue;

      if (lower === 'metadata.json') {
        const meta = parsed as Record<string, unknown>;
        if (meta.appearance === 'light' || meta.appearance === 'dark') {
          appearance = meta.appearance;
        }
        if (typeof meta.durationMs === 'number') {
          metadataDurationMs = meta.durationMs;
        }
        if (meta.format === 'maestro' || meta.format === 'detox') {
          format = meta.format;
        }
        continue;
      }

      if (lower.includes('a11y') || lower.includes('accessibility')) {
        const name = base.replace(/(?:-?a11y|-?accessibility)?\.json$/i, '') || 'screen';
        accessibilityTrees.push({ name, tree: parsed as AccessibilityTreeLike });
        continue;
      }

      // Jest JSON results (Detox)
      const jestParsed = parseJestResultsJson(parsed as Record<string, unknown>);
      if (jestParsed && jestParsed.tests.length > 0) {
        tests.push(...jestParsed.tests);
        if (jestParsed.durationMs !== undefined) {
          jsonDurationMs = (jsonDurationMs ?? 0) + jestParsed.durationMs;
        }
        format = 'detox';
        continue;
      }

      // Maestro commands-*.json or generic results.json
      const record = parsed as Record<string, unknown>;
      if (Array.isArray(record.flows)) {
        format = 'maestro';
        for (const f of record.flows as Array<Record<string, unknown>>) {
          tests.push({
            name: String(f.name ?? `flow-${tests.length + 1}`),
            passed: Boolean(f.passed),
            ...(typeof f.durationMs === 'number' ? { durationMs: f.durationMs } : {}),
            ...(typeof f.error === 'string' ? { error: f.error } : {}),
          });
        }
        if (typeof record.durationMs === 'number') {
          jsonDurationMs = (jsonDurationMs ?? 0) + record.durationMs;
        }
      } else if (Array.isArray(record.tests)) {
        for (const t of record.tests as Array<Record<string, unknown>>) {
          tests.push({
            name: String(t.name ?? `test-${tests.length + 1}`),
            passed: Boolean(t.passed),
            ...(typeof t.durationMs === 'number' ? { durationMs: t.durationMs } : {}),
            ...(typeof t.error === 'string' ? { error: t.error } : {}),
          });
        }
        if (typeof record.durationMs === 'number') {
          jsonDurationMs = (jsonDurationMs ?? 0) + record.durationMs;
        }
      }
    }
  }

  const durationMs =
    metadataDurationMs ??
    (xmlDurationMs !== undefined || jsonDurationMs !== undefined
      ? (xmlDurationMs ?? 0) + (jsonDurationMs ?? 0)
      : undefined);

  return {
    sourceDir: resolved,
    format,
    ...(appearance ? { appearance } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    tests,
    screenshots,
    accessibilityTrees,
  };
}

// ---------------------------------------------------------------------------
// Report Card Generator (`report.json` + self-contained `report.html`)
// ---------------------------------------------------------------------------

async function loadImageRgba(
  shot: ReportCardScreenshotInput
): Promise<{ width: number; height: number; rgba: Uint8Array; pngBytes?: Uint8Array }> {
  if (shot.rgba && shot.width && shot.height) {
    return {
      width: shot.width,
      height: shot.height,
      rgba: shot.rgba,
      pngBytes: shot.pngBytes,
    };
  }
  const pngBytes =
    shot.pngBytes ??
    (shot.pngPath ? new Uint8Array(fs.readFileSync(shot.pngPath)) : undefined);
  if (!pngBytes) {
    throw new Error(`Screenshot "${shot.name}" has neither pngBytes, pngPath, nor rgba buffer`);
  }
  const decoded = await decodePngToRgba(pngBytes);
  return {
    width: decoded.width,
    height: decoded.height,
    rgba: decoded.rgba,
    pngBytes,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function gradeBadgeColor(grade: ReportLetterGrade | null): string {
  if (!grade) return '#64748B';
  if (grade.startsWith('A')) return '#16A34A';
  if (grade.startsWith('B')) return '#2563EB';
  if (grade === 'C') return '#D97706';
  return '#DC2626';
}

function renderReportCardHtml(
  doc: FullReportCardDocument,
  thumbnails: Map<string, { iosDataUri?: string; opDataUri?: string; diffDataUri?: string }>
): string {
  const badgeColor = gradeBadgeColor(doc.grade);
  const badgeText = doc.grade ?? 'N/A';
  const scoreText =
    doc.score !== null
      ? `${doc.score.toFixed(1)} / 100`
      : doc.reason === 'appearance-mismatch'
        ? 'Appearance Mismatch (Light vs Dark)'
        : doc.mode === 'self-check-only'
          ? 'Self-Check Only (No Baseline)'
          : 'Ungraded';

  const warningBanner = doc.warning
    ? `<div class="warn-banner"><strong>Notice:</strong> ${escapeHtml(doc.warning)}</div>`
    : '';

  const speedupBanner =
    doc.timing.speedupRatio !== null
      ? `<div class="pill speedup">${doc.timing.speedupRatio.toFixed(1)}x faster on OpenPeach (${doc.timing.iosDurationMs}ms iOS vs ${doc.timing.openpeachDurationMs}ms OpenPeach)</div>`
      : '';

  const categoryRows = (
    [
      ['Test Results', doc.categories.tests],
      ['Pixel Parity', doc.categories.pixels],
      ['Accessibility', doc.categories.accessibility],
    ] as const
  )
    .map(([label, cat]) => {
      if (!cat.available) {
        return `<div class="cat-card muted">
          <div class="cat-head"><span>${label}</span><span>N/A (weight redistributed)</span></div>
          <div class="bar-bg"><div class="bar-fill" style="width:0%"></div></div>
        </div>`;
      }
      const pct = cat.rawPercent ?? 0;
      return `<div class="cat-card">
        <div class="cat-head">
          <span>${label} <em>(weight ${cat.effectiveWeight}%)</em></span>
          <strong>${cat.weightedPoints.toFixed(1)} / ${cat.effectiveWeight} (${pct.toFixed(1)}%)</strong>
        </div>
        <div class="bar-bg"><div class="bar-fill" style="width:${Math.min(100, Math.max(0, pct))}%"></div></div>
        <div class="cat-sub">${cat.passedCount} / ${cat.totalCount} matched</div>
      </div>`;
    })
    .join('\n');

  const isSelfCheckOnly = doc.mode === 'self-check-only';
  const testRows =
    doc.tests.length === 0
      ? '<tr><td colspan="5" class="empty">No paired test results</td></tr>'
      : doc.tests
          .map((t) => {
            const rowPassed = isSelfCheckOnly
              ? t.openpeachPassed
              : t.iosPassed && t.openpeachPassed;
            const iosCell = isSelfCheckOnly ? '—' : t.iosPassed ? 'PASS' : 'FAIL';
            return `<tr class="${rowPassed ? 'row-pass' : 'row-fail'}">
              <td>${escapeHtml(t.name)}</td>
              <td>${iosCell}</td>
              <td>${t.openpeachPassed ? 'PASS' : 'FAIL'}</td>
              <td>${t.iosDurationMs !== undefined ? `${t.iosDurationMs}ms` : '—'}</td>
              <td>${t.openpeachDurationMs !== undefined ? `${t.openpeachDurationMs}ms` : '—'}</td>
            </tr>`;
          })
          .join('\n');

  const screenshotCards =
    doc.screenshots.length === 0
      ? '<p class="empty">No paired screenshots</p>'
      : doc.screenshots
          .map((s) => {
            const thumbs = thumbnails.get(s.name);
            const imgTag = (uri: string | undefined, alt: string) =>
              uri
                ? `<img src="${uri}" alt="${escapeHtml(alt)}" />`
                : `<div class="img-placeholder">No preview</div>`;
            return `<div class="shot-card ${s.passed ? 'pass' : 'fail'}">
              <div class="shot-head">
                <strong>${escapeHtml(s.name)}</strong>
                <span class="shot-stat">${s.diffPercent.toFixed(3)}% diff (threshold &le; ${s.threshold}%) &mdash; ${s.passed ? 'PASS' : 'FAIL'}</span>
              </div>
              <div class="shot-grid">
                <figure>${imgTag(thumbs?.iosDataUri, `${s.name} native iOS`)}<figcaption>Native iOS</figcaption></figure>
                <figure>${imgTag(thumbs?.opDataUri, `${s.name} OpenPeach`)}<figcaption>OpenPeach</figcaption></figure>
                <figure>${imgTag(thumbs?.diffDataUri, `${s.name} diff heatmap`)}<figcaption>RGBA Diff Heatmap</figcaption></figure>
              </div>
            </div>`;
          })
          .join('\n');

  const a11yRows =
    doc.accessibilityDeltas.length === 0
      ? `<tr><td colspan="5" class="empty">${doc.categories.accessibility.available ? 'Zero accessibility deltas (100% match)' : 'Accessibility data unavailable (weight redistributed)'}</td></tr>`
      : doc.accessibilityDeltas
          .map(
            (d) => `<tr>
              <td>${escapeHtml(d.screen)}</td>
              <td><code>${escapeHtml(d.kind)}</code></td>
              <td><code>${escapeHtml(d.key)}</code></td>
              <td>${escapeHtml(d.iosSummary ?? '—')}</td>
              <td>${escapeHtml(d.openpeachSummary ?? '—')}</td>
            </tr>`
          )
          .join('\n');

  const wcagSection = doc.wcagAudit
    ? `<section>
      <h2>WCAG 2.1 Accessibility Audit (${doc.wcagAudit.passed ? 'PASS' : `${doc.wcagAudit.violationCount} Violation(s)`})</h2>
      <p class="meta">Platform: ${escapeHtml(doc.wcagAudit.platform)} &middot; Nodes audited: ${doc.wcagAudit.nodesAudited} &middot; Text checked: ${doc.wcagAudit.textNodesChecked} &middot; Interactive checked: ${doc.wcagAudit.interactiveNodesChecked}</p>
      ${
        doc.wcagAudit.violations.length === 0
          ? '<p class="empty">Zero WCAG AA violations detected.</p>'
          : `<table><thead><tr><th>Kind</th><th>Node</th><th>Details</th></tr></thead><tbody>${doc.wcagAudit.violations
              .map(
                (v) =>
                  `<tr><td><code>${escapeHtml(v.kind)}</code></td><td>${escapeHtml(v.nodeType)}${v.testID ? ` #${escapeHtml(v.testID)}` : ''}</td><td>${escapeHtml(v.message)}</td></tr>`
              )
              .join('\n')}</tbody></table>`
      }
    </section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(doc.title)} — OpenPeach Report Card</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; background: #0B1020; color: #E2E8F0; line-height: 1.5; padding: 28px; }
  .wrap { max-width: 1120px; margin: 0 auto; }
  .hero { display: flex; align-items: center; justify-content: space-between; gap: 24px; background: #131B31; border: 1px solid #24304F; border-radius: 16px; padding: 24px; margin-bottom: 20px; }
  .grade-badge { width: 88px; height: 88px; border-radius: 20px; display: flex; align-items: center; justify-content: center; font-size: 36px; font-weight: 800; color: #fff; background: ${badgeColor}; flex-shrink: 0; }
  h1 { margin: 0 0 6px; font-size: 24px; }
  .meta { color: #94A3B8; font-size: 13px; }
  .pill { display: inline-block; margin-top: 10px; padding: 5px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; background: #1E293B; color: #38BDF8; border: 1px solid #334155; }
  .cats { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; margin-bottom: 24px; }
  .cat-card { background: #131B31; border: 1px solid #24304F; border-radius: 12px; padding: 14px 16px; }
  .cat-card.muted { opacity: 0.68; }
  .cat-head { display: flex; justify-content: space-between; font-size: 14px; margin-bottom: 8px; }
  .cat-sub { font-size: 12px; color: #94A3B8; margin-top: 6px; }
  .bar-bg { height: 8px; background: #1E293B; border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; background: linear-gradient(90deg, #38BDF8, #22C55E); }
  section { background: #131B31; border: 1px solid #24304F; border-radius: 14px; padding: 20px; margin-bottom: 20px; }
  h2 { margin: 0 0 14px; font-size: 17px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #1E293B; }
  th { color: #94A3B8; font-weight: 600; }
  tr.row-pass td:nth-child(2), tr.row-pass td:nth-child(3) { color: #4ADE80; font-weight: 600; }
  tr.row-fail td:nth-child(2), tr.row-fail td:nth-child(3) { color: #F87171; font-weight: 600; }
  .shot-card { border: 1px solid #24304F; border-radius: 12px; padding: 14px; margin-bottom: 14px; background: #0F172A; }
  .shot-card.fail { border-color: #DC2626; }
  .shot-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; font-size: 14px; }
  .shot-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  figure { margin: 0; text-align: center; }
  figure img { max-width: 100%; max-height: 360px; border-radius: 8px; border: 1px solid #334155; background: #020617; }
  figcaption { font-size: 12px; color: #94A3B8; margin-top: 6px; }
  .img-placeholder { height: 120px; display: flex; align-items: center; justify-content: center; background: #1E293B; border-radius: 8px; color: #64748B; font-size: 12px; }
  .warn-banner { background: #422006; border: 1px solid #D97706; color: #FDE68A; border-radius: 12px; padding: 12px 16px; margin-bottom: 18px; font-size: 13px; }
  .empty { color: #94A3B8; font-style: italic; text-align: center; }
</style>
</head>
<body>
  <div class="wrap">
    ${warningBanner}
    <header class="hero">
      <div>
        <h1>${escapeHtml(doc.title)}</h1>
        <div class="meta">Score: <strong>${escapeHtml(scoreText)}</strong> &middot; Pixel threshold &le; ${doc.threshold}% &middot; Generated ${escapeHtml(doc.generatedAt)}</div>
        ${speedupBanner}
      </div>
      <div class="grade-badge" aria-label="Report Card Grade">${escapeHtml(badgeText)}</div>
    </header>

    <div class="cats">
      ${categoryRows}
    </div>

    <section>
      <h2>Test &amp; Step Parity</h2>
      <table>
        <thead><tr><th>Test / Step</th><th>Native iOS</th><th>OpenPeach</th><th>iOS Time</th><th>OpenPeach Time</th></tr></thead>
        <tbody>${testRows}</tbody>
      </table>
    </section>

    <section>
      <h2>Side-by-Side Screenshots</h2>
      ${screenshotCards}
    </section>

    <section>
      <h2>Accessibility Delta</h2>
      <table>
        <thead><tr><th>Screen</th><th>Delta</th><th>Element</th><th>Native iOS</th><th>OpenPeach</th></tr></thead>
        <tbody>${a11yRows}</tbody>
      </table>
    </section>
    ${wcagSection}
  </div>
</body>
</html>
`;
}

function renderMinimalReportCardHtml(summary: MinimalReportCardSummary): string {
  const badgeColor = gradeBadgeColor(summary.grade);
  const badgeText = summary.grade ?? 'N/A';
  const scoreText =
    summary.score !== null
      ? `${summary.score.toFixed(1)} / 100`
      : summary.reason === 'appearance-mismatch'
        ? 'Appearance Mismatch (Light vs Dark)'
        : 'Ungraded';

  const speedupBanner =
    summary.speedupRatio !== null
      ? `<div class="pill speedup">${summary.speedupRatio.toFixed(1)}x faster on OpenPeach</div>`
      : '';

  const maxDiffText =
    summary.summary.maxDiffPercent !== null
      ? `${summary.summary.maxDiffPercent.toFixed(3)}%`
      : 'N/A';
  const a11yText =
    summary.summary.a11yAvailable && summary.summary.a11yMatchPercent !== null
      ? `${summary.summary.a11yMatchPercent.toFixed(1)}%`
      : 'N/A (weight redistributed)';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>OpenPeach Report Card (Minimal)</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; background: #0B1020; color: #E2E8F0; line-height: 1.5; padding: 28px; }
  .wrap { max-width: 820px; margin: 0 auto; }
  .hero { display: flex; align-items: center; justify-content: space-between; gap: 24px; background: #131B31; border: 1px solid #24304F; border-radius: 16px; padding: 24px; margin-bottom: 20px; }
  .grade-badge { width: 88px; height: 88px; border-radius: 20px; display: flex; align-items: center; justify-content: center; font-size: 36px; font-weight: 800; color: #fff; background: ${badgeColor}; flex-shrink: 0; }
  h1 { margin: 0 0 6px; font-size: 24px; }
  .meta { color: #94A3B8; font-size: 13px; }
  .pill { display: inline-block; margin-top: 10px; padding: 5px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; background: #1E293B; color: #38BDF8; border: 1px solid #334155; }
  section { background: #131B31; border: 1px solid #24304F; border-radius: 14px; padding: 20px; margin-bottom: 20px; }
  h2 { margin: 0 0 14px; font-size: 17px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #1E293B; }
  th { color: #94A3B8; font-weight: 600; }
  .notice { color: #94A3B8; font-size: 12px; margin-top: 12px; }
</style>
</head>
<body>
  <div class="wrap">
    <header class="hero">
      <div>
        <h1>OpenPeach Report Card (Minimal)</h1>
        <div class="meta">Score: <strong>${escapeHtml(scoreText)}</strong> &middot; Status: <strong>${summary.passed ? 'PASS' : 'FAIL'}</strong> &middot; Pixel threshold &le; ${summary.threshold}% &middot; Generated ${escapeHtml(summary.generatedAt)}</div>
        ${speedupBanner}
      </div>
      <div class="grade-badge" aria-label="Report Card Grade">${escapeHtml(badgeText)}</div>
    </header>

    <section>
      <h2>Anonymized Summary</h2>
      <table>
        <thead><tr><th>Metric</th><th>Value</th><th>Weight</th></tr></thead>
        <tbody>
          <tr><td>Tests Passed (Both)</td><td>${summary.summary.testsPassedBoth} / ${summary.summary.testsTotal}</td><td>${summary.weights.tests}%</td></tr>
          <tr><td>Screenshots Passed</td><td>${summary.summary.screenshotsPassed} / ${summary.summary.screenshotsTotal} (max diff ${escapeHtml(maxDiffText)})</td><td>${summary.weights.pixels}%</td></tr>
          <tr><td>Accessibility Parity</td><td>${escapeHtml(a11yText)}</td><td>${summary.weights.accessibility}%</td></tr>
        </tbody>
      </table>
      <p class="notice">Minimal anonymized report &mdash; project paths, titles, raw test names, screenshots, and element labels are omitted.</p>
    </section>
  </div>
</body>
</html>
`;
}

/**
 * Generates a side-by-side Report Card comparing native iOS results (inline or loaded from
 * `--ios-results <dir>`) against OpenPeach results, writing `report.json` (full or anonymized
 * minimal) and self-contained `report.html`.
 */
export async function generateReportCard(
  opts: GenerateReportCardOptions
): Promise<GeneratedReportCard> {
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const mode: ReportCardMode = opts.mode ?? 'full';
  const threshold = opts.threshold ?? DEFAULT_REPORT_CARD_THRESHOLD;
  const channelThreshold = opts.channelThreshold ?? 0;
  const ignoreTopPx = opts.ignoreTopPx ?? 0;
  const ignoreBottomPx = opts.ignoreBottomPx ?? 0;
  const ignoreRects = opts.ignoreRects ?? [];
  const title = opts.title ?? 'OpenPeach vs Native iOS';

  const isSelfCheckOnly = mode === 'self-check-only';
  const effectiveBaselineDir = opts.iosResultsDir ?? opts.baselineDir;
  let iosSide: ReportCardSideInput = isSelfCheckOnly ? {} : (opts.ios ?? {});
  if (!isSelfCheckOnly && effectiveBaselineDir) {
    const loaded = await loadSavedIosResults(effectiveBaselineDir);
    iosSide = {
      tests: iosSide.tests ?? loaded.tests,
      screenshots:
        iosSide.screenshots ??
        loaded.screenshots.map((s) => ({ name: s.name, pngPath: s.path })),
      accessibilityTrees: iosSide.accessibilityTrees ?? loaded.accessibilityTrees,
      durationMs: iosSide.durationMs ?? loaded.durationMs,
      appearance: iosSide.appearance ?? loaded.appearance,
    };
  }

  // Pair tests by name
  const iosTestsByName = new Map<string, SavedIosTestEntry>();
  for (const t of iosSide.tests ?? []) iosTestsByName.set(t.name, t);
  const opTestsByName = new Map<string, SavedIosTestEntry>();
  for (const t of opts.openpeach.tests ?? []) opTestsByName.set(t.name, t);

  const allTestNames = Array.from(
    new Set([...iosTestsByName.keys(), ...opTestsByName.keys()])
  );
  const pairedTests: ReportCardTestPair[] = allTestNames.map((name) => {
    const iosT = iosTestsByName.get(name);
    const opT = opTestsByName.get(name);
    return {
      name,
      iosPassed: iosT?.passed ?? false,
      openpeachPassed: opT?.passed ?? false,
      ...(iosT?.durationMs !== undefined ? { iosDurationMs: iosT.durationMs } : {}),
      ...(opT?.durationMs !== undefined ? { openpeachDurationMs: opT.durationMs } : {}),
      ...(iosT?.error ? { iosError: iosT.error } : {}),
      ...(opT?.error ? { openpeachError: opT.error } : {}),
    };
  });

  // Pair screenshots by normalized name & compute real RGBA pixel diffs
  const iosShotsByKey = new Map<string, ReportCardScreenshotInput>();
  for (const s of iosSide.screenshots ?? []) {
    iosShotsByKey.set(normalizeScreenshotKey(s.name), s);
  }
  const opShotsByKey = new Map<string, ReportCardScreenshotInput>();
  for (const s of opts.openpeach.screenshots ?? []) {
    opShotsByKey.set(normalizeScreenshotKey(s.name), s);
  }

  const pairedShots: ReportCardPairedScreenshotDetail[] = [];
  const thumbnails = new Map<
    string,
    { iosDataUri?: string; opDataUri?: string; diffDataUri?: string }
  >();
  const diffsDir = path.join(outDir, 'diffs');

  for (const [key, iosShot] of iosShotsByKey.entries()) {
    const opShot = opShotsByKey.get(key);
    if (!opShot) continue;

    const iosImg = await loadImageRgba(iosShot);
    const opImg = await loadImageRgba(opShot);

    let diffPixels: number;
    let totalPixels: number;
    let gradedPixels: number;
    let diffPercent: number;
    let ssim: number;
    let diffHeatmapPng: Uint8Array | undefined;
    let dimensionMismatch = false;

    if (iosImg.width !== opImg.width || iosImg.height !== opImg.height) {
      dimensionMismatch = true;
      totalPixels = Math.max(iosImg.width * iosImg.height, opImg.width * opImg.height);
      gradedPixels = totalPixels;
      diffPixels = totalPixels;
      diffPercent = 100;
      ssim = 0;
    } else {
      const cmp = compareRgbaBuffers(opImg.rgba, iosImg.rgba, iosImg.width, iosImg.height, {
        threshold: channelThreshold,
        maxDiffPercent: threshold,
        ignoreTopPx,
        ignoreBottomPx,
        ignoreRects,
      });
      diffPixels = cmp.diffPixels;
      totalPixels = cmp.totalPixels;
      gradedPixels = cmp.gradedPixels;
      diffPercent = Math.round(cmp.diffPercent * 10000) / 10000;
      ssim = cmp.ssim;
      if (mode === 'full') {
        diffHeatmapPng = await encodeRgbaToPng(cmp.diffHeatmap, iosImg.width, iosImg.height);
      }
    }

    let diffHeatmapPath: string | undefined;
    if (diffHeatmapPng && mode === 'full') {
      fs.mkdirSync(diffsDir, { recursive: true });
      const safeName = iosShot.name.replace(/[^a-zA-Z0-9._-]+/g, '_');
      diffHeatmapPath = path.join(diffsDir, `${safeName}-diff.png`);
      fs.writeFileSync(diffHeatmapPath, diffHeatmapPng);
    }

    if (mode === 'full') {
      const iosPng =
        iosImg.pngBytes ?? (await encodeRgbaToPng(iosImg.rgba, iosImg.width, iosImg.height));
      const opPng =
        opImg.pngBytes ?? (await encodeRgbaToPng(opImg.rgba, opImg.width, opImg.height));
      thumbnails.set(iosShot.name, {
        iosDataUri: `data:image/png;base64,${Buffer.from(iosPng).toString('base64')}`,
        opDataUri: `data:image/png;base64,${Buffer.from(opPng).toString('base64')}`,
        ...(diffHeatmapPng
          ? { diffDataUri: `data:image/png;base64,${Buffer.from(diffHeatmapPng).toString('base64')}` }
          : {}),
      });
    }

    pairedShots.push({
      name: iosShot.name,
      width: iosImg.width,
      height: iosImg.height,
      diffPixels,
      totalPixels,
      gradedPixels,
      diffPercent,
      ssim,
      threshold,
      passed: !dimensionMismatch && diffPercent <= threshold,
      ...(iosShot.pngPath ? { iosPath: iosShot.pngPath } : {}),
      ...(opShot.pngPath ? { openpeachPath: opShot.pngPath } : {}),
      ...(diffHeatmapPath ? { diffHeatmapPath } : {}),
      ...(dimensionMismatch ? { dimensionMismatch: true } : {}),
    });
  }

  // Pair accessibility trees
  const iosA11yByKey = new Map<string, { name: string; tree: AccessibilityTreeLike }>();
  for (const a of iosSide.accessibilityTrees ?? []) {
    iosA11yByKey.set(a.name.toLowerCase(), a);
  }
  const opA11yByKey = new Map<string, { name: string; tree: AccessibilityTreeLike }>();
  for (const a of opts.openpeach.accessibilityTrees ?? []) {
    opA11yByKey.set(a.name.toLowerCase(), a);
  }
  const a11yPairs: ReportCardAccessibilityPairInput[] = [];
  for (const [key, iosA] of iosA11yByKey.entries()) {
    const opA = opA11yByKey.get(key);
    if (opA) {
      a11yPairs.push({ name: iosA.name, iosTree: iosA.tree, openpeachTree: opA.tree });
    }
  }

  const selfCheckWarning =
    opts.warning ??
    'Self-check only: no --ios-results or --baseline-dir provided. Parity grade is omitted (grade: null); pass --ios-results <dir> or --baseline-dir <dir> for real parity grading.';

  const opOwnTests = opts.openpeach.tests ?? [];
  const gradeResult: ReportCardGradeResult = isSelfCheckOnly
    ? {
        grade: null,
        score: null,
        passed: opOwnTests.length === 0 ? true : opOwnTests.every((t) => t.passed),
        reason: 'self-check-only',
        warning: selfCheckWarning,
        threshold,
        ...(opts.openpeach.appearance ? { appearance: { openpeach: opts.openpeach.appearance } } : {}),
        categories: {
          tests: {
            available: false,
            baseWeight: REPORT_CARD_WEIGHTS.tests,
            effectiveWeight: 0,
            rawPercent: null,
            weightedPoints: 0,
            passedCount: opOwnTests.filter((t) => t.passed).length,
            totalCount: opOwnTests.length,
          },
          pixels: {
            available: false,
            baseWeight: REPORT_CARD_WEIGHTS.pixels,
            effectiveWeight: 0,
            rawPercent: null,
            weightedPoints: 0,
            passedCount: 0,
            totalCount: 0,
          },
          accessibility: {
            available: false,
            baseWeight: REPORT_CARD_WEIGHTS.accessibility,
            effectiveWeight: 0,
            rawPercent: null,
            weightedPoints: 0,
            passedCount: 0,
            totalCount: 0,
          },
        },
        accessibilityDeltas: [],
      }
    : computeReportCardGrade({
        tests: pairedTests,
        screenshots: pairedShots.map((s) => ({
          name: s.name,
          diffPercent: s.diffPercent,
          diffPixels: s.diffPixels,
          totalPixels: s.totalPixels,
          width: s.width,
          height: s.height,
        })),
        accessibilityPairs: a11yPairs.length > 0 ? a11yPairs : undefined,
        threshold,
        minPassScore: opts.minPassScore,
        appearance: {
          ...(iosSide.appearance ? { ios: iosSide.appearance } : {}),
          ...(opts.openpeach.appearance ? { openpeach: opts.openpeach.appearance } : {}),
        },
      });

  const iosDurationMs = isSelfCheckOnly
    ? null
    : iosSide.durationMs ??
      (pairedTests.some((t) => t.iosDurationMs !== undefined)
        ? pairedTests.reduce((acc, t) => acc + (t.iosDurationMs ?? 0), 0)
        : null);
  const openpeachDurationMs =
    opts.openpeach.durationMs ??
    (pairedTests.some((t) => t.openpeachDurationMs !== undefined)
      ? pairedTests.reduce((acc, t) => acc + (t.openpeachDurationMs ?? 0), 0)
      : null);

  const speedupRatio =
    iosDurationMs !== null &&
    openpeachDurationMs !== null &&
    iosDurationMs > 0 &&
    openpeachDurationMs > 0
      ? Math.round((iosDurationMs / openpeachDurationMs) * 100) / 100
      : null;

  const generatedAt = new Date().toISOString();

  const report: FullReportCardDocument = {
    schemaVersion: 1,
    mode: isSelfCheckOnly ? 'self-check-only' : 'full',
    title,
    generatedAt,
    grade: gradeResult.grade,
    score: gradeResult.score,
    passed: gradeResult.passed,
    ...(gradeResult.reason ? { reason: gradeResult.reason } : {}),
    ...(gradeResult.warning ? { warning: gradeResult.warning } : {}),
    threshold,
    diffConfig: {
      channelThreshold,
      ignoreTopPx,
      ignoreBottomPx,
      ignoreRectsCount: ignoreRects.length,
    },
    timing: {
      iosDurationMs,
      openpeachDurationMs,
      speedupRatio,
    },
    appearance: {
      ...(iosSide.appearance ? { ios: iosSide.appearance } : {}),
      ...(opts.openpeach.appearance ? { openpeach: opts.openpeach.appearance } : {}),
    },
    categories: gradeResult.categories,
    tests: pairedTests,
    screenshots: pairedShots,
    accessibilityDeltas: gradeResult.accessibilityDeltas,
    ...(opts.wcagAudit ? { wcagAudit: opts.wcagAudit } : {}),
  };

  const minimalSummary: MinimalReportCardSummary = {
    schemaVersion: 1,
    mode: isSelfCheckOnly ? 'self-check-only' : 'minimal',
    generatedAt,
    grade: gradeResult.grade,
    score: gradeResult.score,
    passed: gradeResult.passed,
    ...(gradeResult.reason ? { reason: gradeResult.reason } : {}),
    ...(gradeResult.warning ? { warning: gradeResult.warning } : {}),
    threshold,
    speedupRatio,
    summary: {
      testsTotal: pairedTests.length,
      testsPassedBoth: pairedTests.filter((t) => t.iosPassed && t.openpeachPassed).length,
      screenshotsTotal: pairedShots.length,
      screenshotsPassed: pairedShots.filter((s) => s.passed).length,
      maxDiffPercent:
        pairedShots.length > 0
          ? Math.max(...pairedShots.map((s) => s.diffPercent))
          : null,
      a11yAvailable: gradeResult.categories.accessibility.available,
      a11yMatchPercent: gradeResult.categories.accessibility.rawPercent,
      ...(opts.wcagAudit
        ? {
            wcagPassed: opts.wcagAudit.passed,
            wcagViolationCount: opts.wcagAudit.violationCount,
          }
        : {}),
    },
    weights: {
      tests: gradeResult.categories.tests.effectiveWeight,
      pixels: gradeResult.categories.pixels.effectiveWeight,
      accessibility: gradeResult.categories.accessibility.effectiveWeight,
    },
  };

  const reportJsonPath = path.join(outDir, 'report.json');
  const reportHtmlPath = path.join(outDir, 'report.html');

  fs.writeFileSync(
    reportJsonPath,
    JSON.stringify(mode === 'minimal' ? minimalSummary : report, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    reportHtmlPath,
    mode === 'minimal'
      ? renderMinimalReportCardHtml(minimalSummary)
      : renderReportCardHtml(report, thumbnails),
    'utf8'
  );

  return {
    mode,
    gradeResult,
    report,
    minimalSummary,
    reportJsonPath,
    reportHtmlPath,
  };
}
