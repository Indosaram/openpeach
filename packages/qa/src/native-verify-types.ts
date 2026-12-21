/**
 * OpenPeach Native Simulator Verification — Shared Contracts, DI Interfaces,
 * Frozen HTTP+NDJSON Remote Worker Wire Protocol & Performance Budget Grader.
 *
 * Zero-VM safe: contains pure TypeScript types, constants, and pure helpers
 * with zero macOS/Xcode/simctl runtime dependencies.
 */

import type { MultiScreenOracleReport } from './simctl-oracle';

export type NativePlatform = 'ios' | 'android';

export type NativeBackendProvider = 'auto' | 'local' | 'remote' | 'xenoci';

export type NativeExecutionMode = 'local' | 'remote' | 'xenoci';

export interface NativeVerifyProviderInfo {
  name: NativeExecutionMode;
  sponsor?: string;
  machine?: string;
  creditsUrl?: string;
}

export interface XenoCiBackendOptions {
  boxBin?: string;
  allowNpx?: boolean;
  deviceBuild?: boolean;
  shipToTestFlight?: boolean;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}

export type NativeOsEventSpec =
  | { kind: 'openurl'; url: string }
  | { kind: 'location'; lat: number; lon: number }
  | { kind: 'privacy'; action: 'grant' | 'revoke'; service: string }
  | { kind: 'push'; payload: Record<string, unknown> };

export type NativeVerifyPhase =
  | 'upload'
  | 'build'
  | 'boot'
  | 'install'
  | 'launch'
  | 'replay'
  | 'profile'
  | 'grade';

export interface NativeVerifyProgressEvent {
  type: 'phase' | 'log' | 'artifact' | 'complete' | 'error';
  phase?: NativeVerifyPhase;
  message: string;
  timestampMs: number;
  artifactName?: string;
  report?: NativeVerifyReport;
}

export interface PerformanceBudgets {
  maxColdLaunchMs?: number;
  maxPeakMemoryMb?: number;
  minAvgFps?: number;
  maxHitchRatioPercent?: number;
  maxBuildMs?: number;
}

export const DEFAULT_PERFORMANCE_BUDGETS: Readonly<Required<PerformanceBudgets>> = {
  maxColdLaunchMs: 3_000,
  maxPeakMemoryMb: 512,
  minAvgFps: 50,
  maxHitchRatioPercent: 5,
  maxBuildMs: 300_000,
};

export interface PerformanceMetrics {
  coldLaunchMs: number | null;
  peakMemoryMb: number | null;
  avgFps: number | null;
  hitchRatioPercent: number | null;
  cpuPeakPercent: number | null;
  tracePath?: string;
  templateUsed?: string;
}

export interface BudgetViolation {
  metric: string;
  observed: number;
  limit: number;
  unit: string;
}

export interface BudgetEvaluation {
  passed: boolean;
  violations: BudgetViolation[];
}

export interface NativeBuildResult {
  success: boolean;
  durationMs: number;
  cacheHit: boolean;
  appBundlePath: string | null;
  bundleId: string | null;
  derivedDataPath: string;
  scheme: string;
  command: string;
  stderrSnippet?: string;
}

export interface NativeCrashLogSummary {
  crashCount: number;
  errorCount: number;
  crashes: string[];
  logExcerpt: string[];
}

export interface NativeReplaySummary {
  oprecPath: string;
  totalInputs: number;
  executedActions: number;
  skippedActions: number;
  checkpointsCaptured: number;
  checkpointPaths: string[];
  durationMs: number;
}

export interface AppleSigningCredentials {
  issuerId: string;
  keyId: string;
  privateKeyPem: string;
  teamId?: string;
}

export interface NativeVerifyRequest {
  projectDir: string;
  platform: NativePlatform;
  scheme?: string;
  device?: string;
  oprecPath?: string;
  replaySpeed?: number;
  baselineDir?: string;
  profile: boolean;
  xctraceTemplate?: string;
  profileDurationSec?: number;
  budgets?: PerformanceBudgets;
  osEvents?: NativeOsEventSpec[];
  outDir: string;
  deviceBuild?: boolean;
  shipToTestFlight?: boolean;
  appleSigning?: AppleSigningCredentials;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface NativeVerifyReport {
  schemaVersion: 1;
  passed: boolean;
  platform: NativePlatform;
  executionMode: NativeExecutionMode;
  provider?: NativeVerifyProviderInfo;
  device: {
    name: string;
    udid: string;
    runtime: string;
  };
  build: NativeBuildResult;
  launch: {
    launched: boolean;
    pid: number | null;
    coldLaunchMs: number | null;
  };
  logs: NativeCrashLogSummary;
  replay?: NativeReplaySummary;
  visual?: MultiScreenOracleReport;
  performance?: {
    metrics: PerformanceMetrics;
    budget: BudgetEvaluation;
  };
  artifacts: Record<string, string>;
  totalDurationMs: number;
  timestamp: string;
}

// ---------------------------------------------------------------------------
// Dependency Injection Interfaces (Wave 1 Disjoint Track Boundaries)
// ---------------------------------------------------------------------------

export interface NativeProfiler {
  isAvailable(): Promise<boolean>;
  profileSession(opts: {
    udid: string;
    pid: number | null;
    bundleId: string;
    template: string;
    durationSec: number;
    outTracePath: string;
    coldLaunchMs?: number | null;
    signal?: AbortSignal;
  }): Promise<PerformanceMetrics>;
}

export interface NativeOprecReplayer {
  replayFile(opts: {
    oprecPath: string;
    udid: string;
    bundleId: string;
    deviceSize: { width: number; height: number };
    outDir: string;
    speedMultiplier?: number;
    injectOsEvent: (ev: NativeOsEventSpec) => Promise<void>;
    captureCheckpoint: (label: string, outPath: string) => Promise<void>;
  }): Promise<NativeReplaySummary>;
}

export interface NativeVerifyBackend {
  readonly platform: NativePlatform;
  isAvailable(): Promise<{ ok: boolean; reason?: string }>;
  verify(
    req: NativeVerifyRequest,
    onProgress?: (evt: NativeVerifyProgressEvent) => void,
  ): Promise<NativeVerifyReport>;
}

// ---------------------------------------------------------------------------
// Frozen Remote Worker HTTP + NDJSON Wire Contract
// ---------------------------------------------------------------------------

export const REMOTE_STREAM_CONTENT_TYPE = 'application/x-ndjson; charset=utf-8' as const;

export interface RemoteJobCreateJsonBody {
  contentHash: string;
  request: Omit<NativeVerifyRequest, 'projectDir' | 'outDir'>;
  /** Optional client-generated job id (`^[a-zA-Z0-9_-]{1,128}$`) so abort during submit can DELETE by id. */
  jobId?: string;
}

export interface RemoteJobCreateResponse {
  jobId: string;
  status: 'queued' | 'running';
  cacheHit: boolean;
}

export type RemoteJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface RemoteJobStatusResponse {
  jobId: string;
  status: RemoteJobStatus;
  report?: NativeVerifyReport;
  error?: string;
  artifacts: string[];
}

export const ARCHIVE_EXCLUDE_PATTERNS = [
  '.git',
  'node_modules',
  'DerivedData',
  'build',
  '.build',
  '.omo',
  'dist',
  '*.xcresult',
  '*.trace',
] as const;

// ---------------------------------------------------------------------------
// Pure Performance Budget Evaluator
// ---------------------------------------------------------------------------

/**
 * Evaluates observed performance metrics against configured budgets.
 * Only non-null finite observed metrics are checked; omitted or null metrics
 * (e.g. metrics not emitted by the chosen xctrace template) are skipped.
 */
export function evaluatePerformanceBudgets(
  metrics: PerformanceMetrics,
  budgets: PerformanceBudgets,
  buildDurationMs?: number,
): BudgetEvaluation {
  const violations: BudgetViolation[] = [];

  if (
    budgets.maxColdLaunchMs !== undefined &&
    Number.isFinite(budgets.maxColdLaunchMs) &&
    metrics.coldLaunchMs !== null &&
    Number.isFinite(metrics.coldLaunchMs) &&
    metrics.coldLaunchMs > budgets.maxColdLaunchMs
  ) {
    violations.push({
      metric: 'coldLaunchMs',
      observed: metrics.coldLaunchMs,
      limit: budgets.maxColdLaunchMs,
      unit: 'ms',
    });
  }

  if (
    budgets.maxPeakMemoryMb !== undefined &&
    Number.isFinite(budgets.maxPeakMemoryMb) &&
    metrics.peakMemoryMb !== null &&
    Number.isFinite(metrics.peakMemoryMb) &&
    metrics.peakMemoryMb > budgets.maxPeakMemoryMb
  ) {
    violations.push({
      metric: 'peakMemoryMb',
      observed: metrics.peakMemoryMb,
      limit: budgets.maxPeakMemoryMb,
      unit: 'MB',
    });
  }

  if (
    budgets.minAvgFps !== undefined &&
    Number.isFinite(budgets.minAvgFps) &&
    metrics.avgFps !== null &&
    Number.isFinite(metrics.avgFps) &&
    metrics.avgFps < budgets.minAvgFps
  ) {
    violations.push({
      metric: 'avgFps',
      observed: metrics.avgFps,
      limit: budgets.minAvgFps,
      unit: 'fps',
    });
  }

  if (
    budgets.maxHitchRatioPercent !== undefined &&
    Number.isFinite(budgets.maxHitchRatioPercent) &&
    metrics.hitchRatioPercent !== null &&
    Number.isFinite(metrics.hitchRatioPercent) &&
    metrics.hitchRatioPercent > budgets.maxHitchRatioPercent
  ) {
    violations.push({
      metric: 'hitchRatioPercent',
      observed: metrics.hitchRatioPercent,
      limit: budgets.maxHitchRatioPercent,
      unit: '%',
    });
  }

  if (
    budgets.maxBuildMs !== undefined &&
    Number.isFinite(budgets.maxBuildMs) &&
    buildDurationMs !== undefined &&
    Number.isFinite(buildDurationMs) &&
    buildDurationMs > budgets.maxBuildMs
  ) {
    violations.push({
      metric: 'buildDurationMs',
      observed: buildDurationMs,
      limit: budgets.maxBuildMs,
      unit: 'ms',
    });
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}
