/**
 * Sticky PR Visual Regression Diff Bot
 *
 * Reads visual benchmark or oracle JSON reports, formats a compact Markdown
 * diff table tagged with `<!-- openpeach-visual-regression -->`, and posts or
 * updates a single sticky GitHub PR comment in place.
 *
 * Fork-safe: when `GITHUB_TOKEN` is missing, read-only (HTTP 403), or
 * `--dry-run` is passed, writes the exact Markdown table to
 * `$GITHUB_STEP_SUMMARY` (when set) and stdout, exiting 0 unless
 * `--fail-on-regression` detects a diff exceeding the threshold.
 *
 * Usage:
 *   bun run packages/qa/src/pr-comment.ts --report <path> [options]
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { NativeVerifyReport } from './native-verify-types';
import type { PrDemoReport } from './pr-demo-runner';

export const OPENPEACH_PR_COMMENT_MARKER = '<!-- openpeach-visual-regression -->';
export const OPENPEACH_NATIVE_VERIFY_MARKER = '<!-- openpeach-native-verify -->';
export const OPENPEACH_PR_DEMO_MARKER = '<!-- openpeach-ai-pr-demo -->';
export const DEFAULT_VISUAL_DIFF_THRESHOLD = 1.0;
export const DEFAULT_GITHUB_API_BASE = 'https://api.github.com';

export interface VisualRegressionAppEntry {
  id: string;
  name: string;
  platform: string;
  tier: string;
  diffPercent: number;
  threshold: number;
  passed: boolean;
  previewUrl?: string;
  notes?: string;
}

export interface NormalizedVisualRegressionReport {
  entries: VisualRegressionAppEntry[];
  threshold: number;
  allPassed: boolean;
  passedCount: number;
  failedCount: number;
  averageDiffPercent: number;
  maxObservedDiffPercent: number;
  simulator?: string;
  timestamp?: string;
  previewUrl?: string;
  nativeVerify?: NativeVerifyReport;
}

export interface FormatNativeVerifyMarkdownOptions {
  /** Optional secrets to redact from any rendered error or crash output. */
  redactSecrets?: string[];
  /** Include the sticky `<!-- openpeach-native-verify -->` HTML marker (default: true). */
  includeMarker?: boolean;
}

export interface PrCommentCliOptions {
  reportPath: string;
  prNumber?: number;
  repo?: string;
  apiBase: string;
  threshold: number;
  dryRun: boolean;
  failOnRegression: boolean;
  previewUrl?: string;
  manifestPath?: string;
}

export type PrCommentPublishMode = 'created' | 'updated' | 'step-summary' | 'dry-run';

export interface PrCommentPublishResult {
  mode: PrCommentPublishMode;
  commentId?: number;
  commentUrl?: string;
  fallbackReason?: string;
  summaryWrittenTo?: string;
  markdown: string;
  report: NormalizedVisualRegressionReport;
  exitCode: number;
}

export class VisualReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VisualReportError';
  }
}

interface ManifestMeta {
  platform: string;
  tier: string;
  name?: string;
}

interface GitHubIssueComment {
  id: number;
  body?: string;
  html_url?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Redacts a secret token from any string so credentials are never echoed in
 * logs, stdout, stderr, or thrown errors.
 */
export function redactSecret(text: string, secret?: string): string {
  if (!secret || secret.length === 0) {
    return text;
  }
  return text.split(secret).join('[REDACTED]');
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function formatPercent(value: number): string {
  return `${value.toFixed(2)}%`;
}

function loadManifestLookup(manifestPath?: string): Map<string, ManifestMeta> {
  const lookup = new Map<string, ManifestMeta>();
  const candidates = manifestPath
    ? [manifestPath]
    : [path.resolve(process.cwd(), 'benchmarks/external-apps-manifest.json')];

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) {
      continue;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (isPlainObject(raw) && Array.isArray(raw.apps)) {
        for (const item of raw.apps) {
          if (!isPlainObject(item)) continue;
          const id = typeof item.id === 'string' ? item.id : undefined;
          const name = typeof item.name === 'string' ? item.name : undefined;
          const platform =
            typeof item.platform === 'string'
              ? item.platform
              : typeof item.framework === 'string'
                ? item.framework
                : undefined;
          const tier = typeof item.tier === 'string' ? item.tier : undefined;
          if (!platform && !tier) continue;
          const meta: ManifestMeta = {
            platform: platform ?? 'unknown',
            tier: tier ?? 'core',
            name,
          };
          if (id) lookup.set(id.toLowerCase(), meta);
          if (name) lookup.set(name.toLowerCase(), meta);
        }
      }
    } catch {
      // Optional enrichment; ignore unreadable manifest.
    }
  }
  return lookup;
}

function extractDiffPercent(item: Record<string, unknown>, indexLabel: string): number {
  const candidates = [item.diffPercent, item.rgbaDiffPercent, item.pixelDiffPercent];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
      return candidate;
    }
  }
  throw new VisualReportError(
    `Invalid visual report entry (${indexLabel}): missing finite non-negative numeric diffPercent`,
  );
}

function normalizeEntry(
  rawItem: unknown,
  index: number,
  defaultThreshold: number,
  defaultPreviewUrl: string | undefined,
  manifestLookup: Map<string, ManifestMeta>,
): VisualRegressionAppEntry {
  if (!isPlainObject(rawItem)) {
    throw new VisualReportError(`Invalid visual report entry at index ${index}: expected object`);
  }

  const rawId =
    typeof rawItem.id === 'string' && rawItem.id.trim().length > 0
      ? rawItem.id.trim()
      : typeof rawItem.screenName === 'string' && rawItem.screenName.trim().length > 0
        ? rawItem.screenName.trim()
        : typeof rawItem.name === 'string' && rawItem.name.trim().length > 0
          ? rawItem.name.trim()
          : undefined;

  if (!rawId) {
    throw new VisualReportError(
      `Invalid visual report entry at index ${index}: missing string id, name, or screenName`,
    );
  }

  const name =
    typeof rawItem.name === 'string' && rawItem.name.trim().length > 0
      ? rawItem.name.trim()
      : typeof rawItem.screenName === 'string' && rawItem.screenName.trim().length > 0
        ? rawItem.screenName.trim()
        : rawId;

  const meta = manifestLookup.get(rawId.toLowerCase()) ?? manifestLookup.get(name.toLowerCase());

  const platform =
    typeof rawItem.platform === 'string' && rawItem.platform.trim().length > 0
      ? rawItem.platform.trim()
      : typeof rawItem.framework === 'string' && rawItem.framework.trim().length > 0
        ? rawItem.framework.trim()
        : meta?.platform ?? 'unknown';

  const tier =
    typeof rawItem.tier === 'string' && rawItem.tier.trim().length > 0
      ? rawItem.tier.trim()
      : meta?.tier ?? 'core';

  const diffPercent = extractDiffPercent(rawItem, rawId);

  const entryThreshold =
    typeof rawItem.maxDiffPercent === 'number' &&
    Number.isFinite(rawItem.maxDiffPercent) &&
    rawItem.maxDiffPercent > 0
      ? Math.min(rawItem.maxDiffPercent, defaultThreshold)
      : typeof rawItem.threshold === 'number' &&
          Number.isFinite(rawItem.threshold) &&
          rawItem.threshold > 0
        ? Math.min(rawItem.threshold, defaultThreshold)
        : defaultThreshold;

  const explicitlyFailed = rawItem.passed === false;
  const passed = !explicitlyFailed && diffPercent <= entryThreshold;

  const previewUrl =
    typeof rawItem.previewUrl === 'string' && rawItem.previewUrl.trim().length > 0
      ? rawItem.previewUrl.trim()
      : defaultPreviewUrl;

  const notes =
    typeof rawItem.notes === 'string' && rawItem.notes.trim().length > 0
      ? rawItem.notes.trim()
      : undefined;

  return {
    id: rawId,
    name,
    platform,
    tier,
    diffPercent,
    threshold: entryThreshold,
    passed,
    previewUrl,
    notes,
  };
}

/**
 * Normalizes any supported OpenPeach visual report JSON payload into a uniform
 * `NormalizedVisualRegressionReport`.
 */
export function normalizeVisualReport(
  raw: unknown,
  options: {
    defaultThreshold?: number;
    defaultPreviewUrl?: string;
    manifestLookup?: Map<string, ManifestMeta>;
  } = {},
): NormalizedVisualRegressionReport {
  if (!isPlainObject(raw)) {
    throw new VisualReportError('Invalid visual report payload: root must be a JSON object');
  }

  const reportThreshold =
    typeof options.defaultThreshold === 'number' &&
    Number.isFinite(options.defaultThreshold) &&
    options.defaultThreshold > 0
      ? options.defaultThreshold
      : typeof raw.maxAllowedDiffPercent === 'number' &&
          Number.isFinite(raw.maxAllowedDiffPercent) &&
          raw.maxAllowedDiffPercent > 0
        ? raw.maxAllowedDiffPercent
        : DEFAULT_VISUAL_DIFF_THRESHOLD;

  const reportPreviewUrl =
    options.defaultPreviewUrl ??
    (typeof raw.previewUrl === 'string' && raw.previewUrl.trim().length > 0
      ? raw.previewUrl.trim()
      : undefined);

  const manifestLookup = options.manifestLookup ?? new Map<string, ManifestMeta>();

  let rawEntries: unknown[] | undefined;
  if (Array.isArray(raw.apps)) {
    rawEntries = raw.apps;
  } else if (Array.isArray(raw.results)) {
    rawEntries = raw.results;
  } else if (Array.isArray(raw.entries)) {
    rawEntries = raw.entries;
  } else if (Array.isArray(raw.benchmarks)) {
    rawEntries = raw.benchmarks;
  } else if (typeof raw.diffPercent === 'number') {
    rawEntries = [raw];
  }

  if (!rawEntries || rawEntries.length === 0) {
    throw new VisualReportError(
      'Invalid visual report payload: expected non-empty apps[], results[], entries[], benchmarks[], or single OracleGradeReport',
    );
  }

  const entries = rawEntries.map((item, idx) =>
    normalizeEntry(item, idx, reportThreshold, reportPreviewUrl, manifestLookup),
  );

  const passedCount = entries.filter((e) => e.passed).length;
  const failedCount = entries.length - passedCount;
  const allPassed = failedCount === 0;
  const totalDiff = entries.reduce((sum, e) => sum + e.diffPercent, 0);
  const averageDiffPercent = totalDiff / entries.length;
  const maxObservedDiffPercent = entries.reduce(
    (max, e) => (e.diffPercent > max ? e.diffPercent : max),
    0,
  );

  const simulator =
    typeof raw.simulator === 'string' && raw.simulator.trim().length > 0
      ? raw.simulator.trim()
      : isPlainObject(raw.simulator) && typeof raw.simulator.device === 'string'
        ? raw.simulator.device
        : undefined;

  const timestamp =
    typeof raw.timestamp === 'string' && raw.timestamp.trim().length > 0
      ? raw.timestamp.trim()
      : typeof raw.generatedAt === 'string' && raw.generatedAt.trim().length > 0
        ? raw.generatedAt.trim()
        : undefined;

  return {
    entries,
    threshold: reportThreshold,
    allPassed,
    passedCount,
    failedCount,
    averageDiffPercent,
    maxObservedDiffPercent,
    simulator,
    timestamp,
    previewUrl: reportPreviewUrl,
  };
}

/**
 * Loads and validates a visual report JSON file from disk.
 */
export function loadVisualReport(
  reportPath: string,
  options: {
    defaultThreshold?: number;
    defaultPreviewUrl?: string;
    manifestPath?: string;
  } = {},
): NormalizedVisualRegressionReport {
  if (!reportPath || !fs.existsSync(reportPath)) {
    throw new VisualReportError(`Visual report file not found: ${reportPath}`);
  }

  let text: string;
  try {
    text = fs.readFileSync(reportPath, 'utf8');
  } catch (err) {
    throw new VisualReportError(
      `Failed to read visual report file "${reportPath}": ${(err as Error).message}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new VisualReportError(
      `Malformed JSON in visual report "${reportPath}": ${(err as Error).message}`,
    );
  }

  const manifestLookup = loadManifestLookup(options.manifestPath);
  return normalizeVisualReport(parsed, {
    defaultThreshold: options.defaultThreshold,
    defaultPreviewUrl: options.defaultPreviewUrl,
    manifestLookup,
  });
}

/**
 * Renders the sticky PR comment Markdown table with the
 * `<!-- openpeach-visual-regression -->` marker.
 */
export function formatVisualRegressionMarkdown(
  report: NormalizedVisualRegressionReport,
): string {
  const overallBadge = report.allPassed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    OPENPEACH_PR_COMMENT_MARKER,
    `## OpenPeach Visual Regression Report (${overallBadge})`,
    '',
    `**Summary:** ${report.passedCount}/${report.entries.length} passed | Avg RGBA diff: **${formatPercent(report.averageDiffPercent)}** | Max RGBA diff: **${formatPercent(report.maxObservedDiffPercent)}** | Threshold: \`<${report.threshold.toFixed(1)}%\``,
  ];

  const metaParts: string[] = [];
  if (report.simulator) {
    metaParts.push(`Simulator: \`${report.simulator}\``);
  }
  if (report.timestamp) {
    metaParts.push(`Generated: \`${report.timestamp}\``);
  }
  if (report.previewUrl) {
    metaParts.push(`[Live Preview](${report.previewUrl})`);
  }
  if (metaParts.length > 0) {
    lines.push(metaParts.join(' | '));
  }

  lines.push(
    '',
    '| App | Platform | Tier | RGBA Diff % | Threshold | Status | Preview |',
    '| --- | --- | --- | ---: | ---: | :---: | --- |',
  );

  for (const entry of report.entries) {
    const statusBadge = entry.passed ? 'PASS' : 'FAIL';
    const previewCell = entry.previewUrl ? `[Preview](${entry.previewUrl})` : '—';
    lines.push(
      `| ${escapeMarkdownCell(entry.name)} | ${escapeMarkdownCell(entry.platform)} | ${escapeMarkdownCell(entry.tier)} | ${formatPercent(entry.diffPercent)} | <${entry.threshold.toFixed(1)}% | ${statusBadge} | ${previewCell} |`,
    );
  }

  if (!report.allPassed) {
    const failedNames = report.entries
      .filter((e) => !e.passed)
      .map((e) => `${e.name} (${formatPercent(e.diffPercent)})`)
      .join(', ');
    lines.push('', `> Regression detected above threshold: ${failedNames}`);
  }

  if (report.nativeVerify) {
    lines.push('', formatNativeVerifyMarkdown(report.nativeVerify, { includeMarker: false }));
  }

  return lines.join('\n');
}

function redactNativeText(text: string, secrets?: string[]): string {
  let sanitized = text;
  if (secrets) {
    for (const secret of secrets) {
      sanitized = redactSecret(sanitized, secret);
    }
  }
  sanitized = sanitized
    .replace(/(Bearer\s+)[^\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(--token(?:=|\s+))[^\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(OPENPEACH_WORKER_TOKEN=)[^\s"'`]+/g, '$1[REDACTED]');
  return sanitized;
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} s (${Math.round(ms)} ms)`;
  }
  return `${Math.round(ms)} ms`;
}

function formatExecutionBackendLabel(report: NativeVerifyReport): string {
  const provider = report.provider;
  if (provider) {
    if (provider.name === 'xenoci') {
      if (provider.sponsor?.trim()) {
        return provider.sponsor.trim();
      }
      if (provider.machine?.trim()) {
        return `XenoCI (${provider.machine.trim()})`;
      }
      return 'XenoCI (Mac mini M4)';
    }
    if (provider.name === 'remote') {
      return 'BYO Remote Mac';
    }
    if (provider.name === 'local') {
      return 'Local Mac';
    }
  }

  switch (report.executionMode) {
    case 'xenoci':
      return 'XenoCI (Mac mini M4)';
    case 'remote':
      return 'BYO Remote Mac';
    case 'local':
    default:
      return 'Local Mac';
  }
}

/**
 * Pure additive helper that renders a `NativeVerifyReport` as compact,
 * PR-comment-ready Markdown with build, launch, performance budget, visual
 * oracle match %, crash count, and redacted error summary.
 */
export function formatNativeVerifyMarkdown(
  report: NativeVerifyReport,
  options: FormatNativeVerifyMarkdownOptions = {},
): string {
  const includeMarker = options.includeMarker !== false;
  const overallBadge = report.passed ? 'PASS' : 'FAIL';
  const executionBackendLabel = formatExecutionBackendLabel(report);
  const perfMetrics = report.performance?.metrics;
  const perfBudget = report.performance?.budget;
  const violationsByMetric = new Map(
    (perfBudget?.violations ?? []).map((v) => [v.metric, v]),
  );

  const coldLaunchMs = perfMetrics?.coldLaunchMs ?? report.launch.coldLaunchMs;
  const peakMemoryMb = perfMetrics?.peakMemoryMb ?? null;
  const avgFps = perfMetrics?.avgFps ?? null;
  const hitchRatioPercent = perfMetrics?.hitchRatioPercent ?? null;

  const lines: string[] = [];
  if (includeMarker) {
    lines.push(OPENPEACH_NATIVE_VERIFY_MARKER);
  }

  lines.push(
    `## OpenPeach Native Verification (${overallBadge})`,
    '',
    `**Status:** ${overallBadge} | **Platform:** \`${escapeMarkdownCell(report.platform)}\` (${escapeMarkdownCell(report.executionMode)}) | **Device:** \`${escapeMarkdownCell(report.device.name)}\` (\`${escapeMarkdownCell(report.device.runtime)}\`) | **Total:** ${formatDurationMs(report.totalDurationMs)}`,
    `Execution Backend: ${escapeMarkdownCell(executionBackendLabel)}`,
    '',
    '| Metric | Value | Status |',
    '| --- | --- | :---: |',
    `| Build (${escapeMarkdownCell(report.build.scheme)}) | ${formatDurationMs(report.build.durationMs)} (${report.build.cacheHit ? 'cache hit' : 'fresh build'}) | ${report.build.success ? (violationsByMetric.has('buildDurationMs') ? 'FAIL' : 'PASS') : 'FAIL'} |`,
    `| Cold Launch | ${coldLaunchMs !== null ? `${Math.round(coldLaunchMs)} ms` : '—'} | ${!report.launch.launched ? 'FAIL' : violationsByMetric.has('coldLaunchMs') ? 'FAIL' : coldLaunchMs !== null ? 'PASS' : '—'} |`,
    `| Peak Memory | ${peakMemoryMb !== null ? `${peakMemoryMb.toFixed(1)} MB` : '—'} | ${violationsByMetric.has('peakMemoryMb') ? 'FAIL' : peakMemoryMb !== null ? 'PASS' : '—'} |`,
    `| Avg FPS | ${avgFps !== null ? `${avgFps.toFixed(1)} fps` : '—'} | ${violationsByMetric.has('avgFps') ? 'FAIL' : avgFps !== null ? 'PASS' : '—'} |`,
    `| Hitch Ratio | ${hitchRatioPercent !== null ? `${hitchRatioPercent.toFixed(2)}%` : '—'} | ${violationsByMetric.has('hitchRatioPercent') ? 'FAIL' : hitchRatioPercent !== null ? 'PASS' : '—'} |`,
  );

  if (report.visual) {
    const matchPct = Math.max(0, 100 - report.visual.averageDiffPercent);
    lines.push(
      `| Visual Oracle Match | ${matchPct.toFixed(2)}% (avg diff ${formatPercent(report.visual.averageDiffPercent)}, max ${formatPercent(report.visual.maxObservedDiffPercent)}) | ${report.visual.allPassed ? 'PASS' : 'FAIL'} |`,
    );
  }

  lines.push(
    `| Crashes | ${report.logs.crashCount} crash(es), ${report.logs.errorCount} error(s) | ${report.logs.crashCount === 0 ? 'PASS' : 'FAIL'} |`,
  );

  if (report.replay) {
    lines.push(
      `| Replay (\`.oprec\`) | ${report.replay.executedActions}/${report.replay.totalInputs} executed (${report.replay.skippedActions} skipped), ${report.replay.checkpointsCaptured} checkpoint(s) | PASS |`,
    );
  }

  if (perfBudget) {
    const budgetStatus = perfBudget.passed ? 'PASS' : 'FAIL';
    const templateNote = perfMetrics?.templateUsed
      ? ` (template: \`${escapeMarkdownCell(perfMetrics.templateUsed)}\`)`
      : '';
    lines.push('', `### Performance Budgets (${budgetStatus})${templateNote}`);

    if (perfBudget.violations.length === 0) {
      lines.push('', 'All configured performance budgets passed.');
    } else {
      lines.push(
        '',
        '| Metric | Observed | Limit | Status |',
        '| --- | ---: | ---: | :---: |',
      );
      for (const v of perfBudget.violations) {
        const unitSuffix = v.unit ? ` ${v.unit}` : '';
        lines.push(
          `| ${escapeMarkdownCell(v.metric)} | ${v.observed}${unitSuffix} | ${v.limit}${unitSuffix} | FAIL |`,
        );
      }
    }
  }

  const errorParts: string[] = [];
  if (!report.build.success && report.build.stderrSnippet) {
    const cleanStderr = redactNativeText(report.build.stderrSnippet, options.redactSecrets)
      .trim()
      .slice(0, 500);
    if (cleanStderr.length > 0) {
      errorParts.push(`Build error: ${cleanStderr}`);
    }
  }
  if (report.logs.crashCount > 0 && report.logs.crashes.length > 0) {
    const cleanCrashes = report.logs.crashes
      .slice(0, 5)
      .map((c) => redactNativeText(c, options.redactSecrets));
    errorParts.push(`Crashes: ${cleanCrashes.join(', ')}`);
  }

  if (errorParts.length > 0) {
    lines.push('', '### Error Summary', '');
    for (const part of errorParts) {
      lines.push(`> ${escapeMarkdownCell(part)}`);
    }
  }

  return lines.join('\n');
}

export function formatAiPrDemoMarkdown(
  demo: PrDemoReport,
  options: { includeMarker?: boolean } = {}
): string {
  const lines: string[] = [];
  if (options.includeMarker !== false) {
    lines.push(OPENPEACH_PR_DEMO_MARKER);
  }
  const statusLabel = demo.passed ? 'Passed' : 'Failed';
  const durationSec = (Math.max(0, demo.durationMs) / 1000).toFixed(2);
  lines.push(`### ${demo.title} — ${statusLabel}`);
  lines.push('');
  lines.push(
    `**${demo.stepCount} step(s)** · **${durationSec}s**` +
      (demo.inferredScreens.length > 0
        ? ` · Screens: ${demo.inferredScreens.map((s) => `\`${s}\``).join(', ')}`
        : '')
  );
  lines.push('');
  lines.push(`> ${demo.rationale.replace(/\r?\n/g, '\n> ')}`);
  lines.push('');

  if (demo.thumbnails.length > 0) {
    const cells = demo.thumbnails.map((thumb) => {
      const img = `![${escapeMarkdownCell(thumb.label)}](${thumb.imageUrl})`;
      const content = thumb.href ? `[${img}](${thumb.href})` : img;
      return `<td>${content}<br/><sub>${escapeMarkdownCell(thumb.label)}</sub></td>`;
    });
    lines.push(`<table><tr>${cells.join('')}</tr></table>`);
    lines.push('');
  }

  const links: string[] = [];
  if (demo.previewUrl) links.push(`[Open interactive preview](${demo.previewUrl})`);
  if (demo.flowPath) links.push(`Flow: \`${path.basename(demo.flowPath)}\``);
  if (demo.recordingPath) links.push(`Recording: \`${path.basename(demo.recordingPath)}\``);
  if (links.length > 0) {
    lines.push(links.join(' · '));
  }
  return lines.join('\n') + '\n';
}

/**
 * Alias for `formatNativeVerifyMarkdown` for ergonomic PR comment generation.
 */
export const formatNativeVerifyPrComment = formatNativeVerifyMarkdown;

/**
 * Resolves the GitHub Pull Request number from CLI flag, environment
 * variables, `GITHUB_REF`, or the GitHub Actions event payload JSON.
 */
export function resolvePrNumber(params: {
  explicitPr?: number;
  env?: Record<string, string | undefined>;
  eventPayload?: unknown;
}): number | undefined {
  if (
    typeof params.explicitPr === 'number' &&
    Number.isInteger(params.explicitPr) &&
    params.explicitPr > 0
  ) {
    return params.explicitPr;
  }

  const env = params.env ?? process.env;

  for (const key of ['PR_NUMBER', 'GITHUB_PR_NUMBER']) {
    const val = env[key];
    if (val && /^\d+$/.test(val.trim())) {
      const parsed = Number.parseInt(val.trim(), 10);
      if (parsed > 0) return parsed;
    }
  }

  const ref = env.GITHUB_REF;
  if (ref) {
    const match = ref.match(/^refs\/pull\/(\d+)\//);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (parsed > 0) return parsed;
    }
  }

  let payload = params.eventPayload;
  if (!payload && env.GITHUB_EVENT_PATH && fs.existsSync(env.GITHUB_EVENT_PATH)) {
    try {
      payload = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    } catch {
      payload = undefined;
    }
  }

  if (isPlainObject(payload)) {
    if (isPlainObject(payload.pull_request) && typeof payload.pull_request.number === 'number') {
      return payload.pull_request.number;
    }
    if (isPlainObject(payload.issue) && typeof payload.issue.number === 'number') {
      return payload.issue.number;
    }
    if (typeof payload.number === 'number' && payload.number > 0) {
      return payload.number;
    }
  }

  return undefined;
}

/**
 * Parses CLI arguments for `pr-comment.ts`.
 */
export function parsePrCommentArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): PrCommentCliOptions {
  let reportPath = '';
  let prNumber: number | undefined;
  let repo = env.GITHUB_REPOSITORY;
  let apiBase = env.GITHUB_API_URL || DEFAULT_GITHUB_API_BASE;
  let threshold = DEFAULT_VISUAL_DIFF_THRESHOLD;
  let dryRun = false;
  let failOnRegression = false;
  let previewUrl: string | undefined;
  let manifestPath: string | undefined;

  const nextValue = (index: number, flag: string): string => {
    const val = argv[index + 1];
    if (!val || val.startsWith('--')) {
      throw new VisualReportError(`Missing value for CLI flag ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--report':
      case '-r':
        reportPath = nextValue(i, arg);
        i++;
        break;
      case '--pr': {
        const val = nextValue(i, arg);
        if (!/^\d+$/.test(val)) {
          throw new VisualReportError(`Invalid --pr number: "${val}"`);
        }
        prNumber = Number.parseInt(val, 10);
        i++;
        break;
      }
      case '--repo':
        repo = nextValue(i, arg);
        i++;
        break;
      case '--api-base':
        apiBase = nextValue(i, arg);
        i++;
        break;
      case '--threshold': {
        const val = nextValue(i, arg);
        const parsed = Number.parseFloat(val);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new VisualReportError(`Invalid --threshold value: "${val}"`);
        }
        threshold = parsed;
        i++;
        break;
      }
      case '--preview-url':
        previewUrl = nextValue(i, arg);
        i++;
        break;
      case '--manifest':
        manifestPath = nextValue(i, arg);
        i++;
        break;
      case '--dry-run':
        dryRun = true;
        break;
      case '--fail-on-regression':
        failOnRegression = true;
        break;
      default:
        throw new VisualReportError(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!reportPath) {
    throw new VisualReportError('Missing required --report <path> argument');
  }

  const resolvedPr = resolvePrNumber({ explicitPr: prNumber, env });

  return {
    reportPath,
    prNumber: resolvedPr,
    repo: repo?.trim() || undefined,
    apiBase: apiBase.replace(/\/+$/, ''),
    threshold,
    dryRun,
    failOnRegression,
    previewUrl,
    manifestPath,
  };
}

function writeStepSummary(markdown: string, stepSummaryPath?: string): string | undefined {
  if (!stepSummaryPath || stepSummaryPath.trim().length === 0) {
    return undefined;
  }
  const dir = path.dirname(stepSummaryPath);
  if (dir && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.appendFileSync(stepSummaryPath, `${markdown}\n`, 'utf8');
  return stepSummaryPath;
}

function parseRepoSlug(repo?: string): { owner: string; name: string } | undefined {
  if (!repo) return undefined;
  const parts = repo.trim().split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return undefined;
  }
  return { owner: parts[0], name: parts[1] };
}

/**
 * Posts or updates a sticky GitHub PR comment containing the visual regression
 * report. Falls back gracefully to `$GITHUB_STEP_SUMMARY` when running on a
 * fork PR (HTTP 403), when `GITHUB_TOKEN` is missing, when PR/repo metadata is
 * absent, or when `--dry-run` is enabled.
 */
export async function postOrUpdateStickyPrComment(params: {
  markdown: string;
  report: NormalizedVisualRegressionReport;
  repo?: string;
  prNumber?: number;
  token?: string;
  apiBase?: string;
  dryRun?: boolean;
  failOnRegression?: boolean;
  stepSummaryPath?: string;
  fetchImpl?: typeof fetch;
}): Promise<PrCommentPublishResult> {
  const {
    markdown,
    report,
    repo,
    prNumber,
    token,
    dryRun = false,
    failOnRegression = false,
    stepSummaryPath,
  } = params;
  const apiBase = (params.apiBase || DEFAULT_GITHUB_API_BASE).replace(/\/+$/, '');
  const fetchFn = params.fetchImpl ?? fetch;
  const exitCode = failOnRegression && !report.allPassed ? 1 : 0;

  const fallback = (mode: 'dry-run' | 'step-summary', reason: string): PrCommentPublishResult => {
    const writtenPath = writeStepSummary(markdown, stepSummaryPath);
    return {
      mode,
      fallbackReason: reason,
      summaryWrittenTo: writtenPath,
      markdown,
      report,
      exitCode,
    };
  };

  if (dryRun) {
    return fallback('dry-run', 'Dry-run mode enabled');
  }

  if (!token || token.trim().length === 0) {
    return fallback('step-summary', 'GITHUB_TOKEN is not set; falling back to step summary');
  }

  const slug = parseRepoSlug(repo);
  if (!slug || !prNumber) {
    return fallback(
      'step-summary',
      'Missing repository slug or PR number; falling back to step summary',
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'openpeach-visual-regression-bot',
  };

  const listUrl = `${apiBase}/repos/${encodeURIComponent(slug.owner)}/${encodeURIComponent(slug.name)}/issues/${prNumber}/comments?per_page=100`;
  const listRes = await fetchFn(listUrl, { method: 'GET', headers });

  if (listRes.status === 403) {
    return fallback(
      'step-summary',
      'GitHub API returned HTTP 403 while listing PR comments (fork/read-only token)',
    );
  }

  if (!listRes.ok) {
    const bodyText = redactSecret(await listRes.text().catch(() => ''), token);
    throw new VisualReportError(
      `GitHub API GET comments failed with HTTP ${listRes.status}: ${bodyText.slice(0, 240)}`,
    );
  }

  const existingComments = (await listRes.json()) as GitHubIssueComment[];
  const stickyComment = Array.isArray(existingComments)
    ? existingComments.find(
        (c) =>
          isPlainObject(c) &&
          typeof c.id === 'number' &&
          typeof c.body === 'string' &&
          c.body.includes(OPENPEACH_PR_COMMENT_MARKER),
      )
    : undefined;

  if (stickyComment) {
    const patchUrl = `${apiBase}/repos/${encodeURIComponent(slug.owner)}/${encodeURIComponent(slug.name)}/issues/comments/${stickyComment.id}`;
    const patchRes = await fetchFn(patchUrl, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ body: markdown }),
    });

    if (patchRes.status === 403) {
      return fallback(
        'step-summary',
        'GitHub API returned HTTP 403 while updating sticky PR comment (fork/read-only token)',
      );
    }

    if (!patchRes.ok) {
      const bodyText = redactSecret(await patchRes.text().catch(() => ''), token);
      throw new VisualReportError(
        `GitHub API PATCH comment failed with HTTP ${patchRes.status}: ${bodyText.slice(0, 240)}`,
      );
    }

    const updated = (await patchRes.json()) as GitHubIssueComment;
    return {
      mode: 'updated',
      commentId: updated.id ?? stickyComment.id,
      commentUrl: updated.html_url,
      markdown,
      report,
      exitCode,
    };
  }

  const postUrl = `${apiBase}/repos/${encodeURIComponent(slug.owner)}/${encodeURIComponent(slug.name)}/issues/${prNumber}/comments`;
  const postRes = await fetchFn(postUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ body: markdown }),
  });

  if (postRes.status === 403) {
    return fallback(
      'step-summary',
      'GitHub API returned HTTP 403 while creating sticky PR comment (fork/read-only token)',
    );
  }

  if (!postRes.ok) {
    const bodyText = redactSecret(await postRes.text().catch(() => ''), token);
    throw new VisualReportError(
      `GitHub API POST comment failed with HTTP ${postRes.status}: ${bodyText.slice(0, 240)}`,
    );
  }

  const created = (await postRes.json()) as GitHubIssueComment;
  return {
    mode: 'created',
    commentId: created.id,
    commentUrl: created.html_url,
    markdown,
    report,
    exitCode,
  };
}

/**
 * Executes the CLI flow and returns the process exit code.
 */
export async function runPrCommentCli(
  argv: string[],
  deps: {
    env?: Record<string, string | undefined>;
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  const token = env.GITHUB_TOKEN;

  try {
    const options = parsePrCommentArgs(argv, env);
    const report = loadVisualReport(options.reportPath, {
      defaultThreshold: options.threshold,
      defaultPreviewUrl: options.previewUrl,
      manifestPath: options.manifestPath,
    });
    const markdown = formatVisualRegressionMarkdown(report);

    const result = await postOrUpdateStickyPrComment({
      markdown,
      report,
      repo: options.repo,
      prNumber: options.prNumber,
      token,
      apiBase: options.apiBase,
      dryRun: options.dryRun,
      failOnRegression: options.failOnRegression,
      stepSummaryPath: env.GITHUB_STEP_SUMMARY,
      fetchImpl: deps.fetchImpl,
    });

    if (result.mode === 'created') {
      stdout(
        `Created sticky PR visual regression comment #${result.commentId ?? 'unknown'}${result.commentUrl ? ` (${result.commentUrl})` : ''}`,
      );
    } else if (result.mode === 'updated') {
      stdout(
        `Updated sticky PR visual regression comment #${result.commentId ?? 'unknown'}${result.commentUrl ? ` (${result.commentUrl})` : ''}`,
      );
    } else {
      stdout(markdown);
    }

    if (result.exitCode !== 0) {
      stderr(
        `Visual regression check failed: ${report.failedCount} app(s) exceeded ${report.threshold.toFixed(1)}% threshold (max observed: ${report.maxObservedDiffPercent.toFixed(2)}%).`,
      );
    }

    return result.exitCode;
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    stderr(redactSecret(`openpeach pr-comment error: ${rawMessage}`, token));
    return 1;
  }
}

if (import.meta.main) {
  runPrCommentCli(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
