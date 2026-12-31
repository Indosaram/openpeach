/**
 * OpenPeach QA Infrastructure Entrypoint
 *
 * Exports the headless QARunner, Pixel-Diff grading harness,
 * Manifest v2 schema/Chrome/git-audit helpers, Deterministic Network Replay tape,
 * and Byte-Budget CI guard.
 */

export { QARunner } from '../../core/src/index';

export {
  compareRgbaBuffers,
  computeRgbaSsim,
  resolveIgnoreTestIds,
  type IgnoreRect,
  type LayoutNodeLike,
  type PixelDiffOptions,
  type PixelDiffResult,
} from './pixel-diff';

export {
  NetworkReplayTape,
  NetworkReplayMissError,
  normalizeReplayUrl,
  hashReplayRequestBody,
  extractGraphqlOperationName,
  type ReplayRequestBody,
  type RecordedResponse,
  type RecordResponseInput,
  type NetworkReplayEntry,
  type NetworkReplayMatchOptions,
  type NetworkFaultRule,
  type WebSocketTapeFrame,
  type WebSocketReplayEntry,
  type NetworkReplayStats,
  type SerializedNetworkReplayTape,
  type ReplayFetchOptions,
} from './network-replay';

export {
  validateManifestV2,
  loadBenchmarkManifest,
  resolveBaselinePngPath,
  resolveExternalAppsRoot,
  resolveChromeBinary,
  auditExternalAppGitClean,
  assertExternalAppGitClean,
  ManifestValidationError,
  ChromeBinaryNotFoundError,
  DirtyExternalAppError,
  type ManifestTier,
  type ManifestPlatform,
  type ManifestFramework,
  type ManifestInteractionStep,
  type ManifestSimulatorConfig,
  type ManifestAppV2,
  type BenchmarkManifestV2,
  type ChromeBinaryResolutionOptions,
  type ExternalRepoGitAudit,
} from './manifest';

export {
  ByteBudgetGuard,
  type ByteBudgetConfig,
  type ModuleBudgetResult,
  type ByteBudgetReport,
} from './budget';

export {
  decodePngToRgba,
  encodeRgbaToPng,
  discoverSimulator,
  installApp,
  launchApp,
  terminateApp,
  setStatusBarOverride,
  clearStatusBarOverride,
  captureSimulatorScreenshot,
  gradeAgainstSimulator,
  runMultiScreenOracle,
  type SimDevice,
  type StatusBarOverrideOptions,
  type DecodedRgbaImage,
  type CapturedScreenshot,
  type GradeParams,
  type OracleGradeReport,
  type MultiScreenOracleReport,
} from './simctl-oracle';

export {
  OPENPEACH_PR_COMMENT_MARKER,
  OPENPEACH_NATIVE_VERIFY_MARKER,
  DEFAULT_VISUAL_DIFF_THRESHOLD,
  DEFAULT_GITHUB_API_BASE,
  VisualReportError,
  redactSecret,
  normalizeVisualReport,
  loadVisualReport,
  formatVisualRegressionMarkdown,
  formatNativeVerifyMarkdown,
  formatNativeVerifyPrComment,
  resolvePrNumber,
  parsePrCommentArgs,
  postOrUpdateStickyPrComment,
  runPrCommentCli,
  type VisualRegressionAppEntry,
  type NormalizedVisualRegressionReport,
  type FormatNativeVerifyMarkdownOptions,
  type PrCommentCliOptions,
  type PrCommentPublishMode,
  type PrCommentPublishResult,
} from './pr-comment';

export {
  validateCiWorkflowYaml,
  assertValidCiWorkflowYaml,
  CiWorkflowValidationError,
  type CiWorkflowValidationResult,
} from './ci-workflow-validator';

export {
  DEFAULT_PERFORMANCE_BUDGETS,
  REMOTE_STREAM_CONTENT_TYPE,
  ARCHIVE_EXCLUDE_PATTERNS,
  evaluatePerformanceBudgets,
  type NativePlatform,
  type NativeBackendProvider,
  type NativeExecutionMode,
  type NativeVerifyProviderInfo,
  type XenoCiBackendOptions,
  type NativeOsEventSpec,
  type NativeVerifyPhase,
  type NativeVerifyProgressEvent,
  type PerformanceBudgets,
  type PerformanceMetrics,
  type BudgetViolation,
  type BudgetEvaluation,
  type NativeBuildResult,
  type NativeCrashLogSummary,
  type NativeReplaySummary,
  type NativeVerifyRequest,
  type NativeVerifyReport,
  type NativeProfiler,
  type NativeOprecReplayer,
  type NativeVerifyBackend,
  type RemoteJobCreateJsonBody,
  type RemoteJobCreateResponse,
  type RemoteJobStatus,
  type RemoteJobStatusResponse,
} from './native-verify-types';

export {
  TAR_BLOCK_SIZE,
  DEFAULT_MAX_UNCOMPRESSED_BYTES,
  ArchiveSecurityError,
  packFilteredProjectArchive,
  extractSafeTarGz,
  type ArchiveSecurityErrorCode,
  type PackArchiveOptions,
  type PackArchiveResult,
  type ExtractArchiveOptions,
  type ExtractArchiveResult,
} from './archive';

export {
  DEFAULT_LOG_MAX_LINES,
  DEFAULT_LOG_MAX_BYTES,
  DEFAULT_LOG_TIMEOUT_MS,
  BUILD_STAMP_FILENAME,
  DefaultProcessRunner,
  defaultProcessRunner,
  detectIosBuildTarget,
  resolveIosScheme,
  computeLogicalDerivedDataKey,
  computeLockfileHash,
  computeProjectSourceHash,
  WarmSimulatorPool,
  injectOsEvent,
  scanCrashReports,
  captureBoundedLogsAndCrashes,
  IosNativeVerifyBackend,
  type ProcessRunOptions,
  type ProcessRunResult,
  type ProcessRunner,
  type IosBuildTarget,
  type OpenPeachBuildStamp,
  type SimulatorLease,
  type IosNativeVerifyBackendOptions,
} from './native-ios-backend';

export {
  DEFAULT_XCTRACE_TEMPLATE,
  SUPPORTED_XCTRACE_SCHEMAS,
  createDefaultXctraceProcessRunner,
  parseXctraceTocSchemas,
  parseXctraceXmlTables,
  XctraceProfiler,
  type XctraceSchemaName,
  type XctraceRunOptions,
  type XctraceRunResult,
  type XctraceProcessRunner,
  type DefaultProcessRunnerDeps,
  type ParseXctraceXmlOptions,
  type XctraceProfilerOptions,
} from './xctrace-profiler';

export {
  MIN_REPLAY_SPEED,
  MAX_REPLAY_SPEED,
  DEFAULT_REPLAY_SPEED,
  OprecParseError,
  parseOprecForNativeReplay,
  compileOprecToNativePlan,
  clampReplaySpeed,
  OprecNativeReplayer,
  type OprecOsEventEntry,
  type OprecCheckpointEntry,
  type ParsedNativeOprec,
  type NativeReplayOsEventAction,
  type NativeReplayUiInputAction,
  type NativeReplayCheckpointAction,
  type NativeReplayAction,
  type NativeTouchDriver,
  type NativeReplaySkippedRecord,
  type OprecNativeReplayerOptions,
} from './oprec-native-replay';

export {
  REMOTE_PROTOCOL_VERSION,
  DEFAULT_REMOTE_TIMEOUT_MS,
  DEFAULT_HEALTH_TIMEOUT_MS,
  DEFAULT_POLL_INTERVAL_MS,
  RemoteMacClientError,
  validateSafeArtifactFilename,
  RemoteMacVerifyBackend,
  type RemoteMacClientErrorCode,
  type RemoteMacVerifyBackendOptions,
  type RemoteNativeVerifyRequest,
} from './remote-mac-client';

export {
  COASTING_TAP_SCENARIO_ID,
  runFrameLoopCoastingTapProbe,
  runBrowserRuntimeCoastingTapProbe,
  buildIosUiScrollViewContractOutcome,
  runCoastingTapParityAB,
  type ReferenceIosMode,
  type CoastingTapRuntimeId,
  type CoastingTapParityField,
  type CoastingTapMetrics,
  type CoastingTapOutcome,
  type CoastingTapParityMismatch,
  type XcodeSimctlProbeConfig,
  type CoastingTapParityABOptions,
  type CoastingTapParityABReport,
} from './interaction-parity-ab';

export {
  DEFAULT_IPA_MAX_ENTRIES,
  DEFAULT_IPA_MAX_UNCOMPRESSED_BYTES,
  IpaSecurityError,
  IpaValidationError,
  validateSafeZipEntryPath,
  listZipEntries,
  createZipArchive,
  parsePlistBuffer,
  inspectMachOBuffer,
  parseHermesBytecodeHeader,
  decrushCgbiPng,
  inspectAssetsCar,
  extractAndInspectIpa,
  inspectIpa,
  type IpaSecurityErrorCode,
  type IpaValidationErrorCode,
  type ZipEntryMeta,
  type ExtractIpaOptions,
  type MachOPlatform,
  type MachOSliceInfo,
  type MachOInspection,
  type IpaFrameworkKind,
  type RnBundleFormat,
  type HermesBytecodeInfo,
  type AssetsCarInfo,
  type IpaMetadata,
  type IpaPayloadInfo,
  type IpaInspection,
  type ExtractedIpaHandle,
} from './ipa-loader';

export {
  comparePage,
  type PageCapture,
  type PageCompareOptions,
  type PageCompareResult,
  type PageDifference,
  type PageElement,
  type PageRect,
} from './page-compare';

export {
  discoverConnectedIosDevices,
  runIpaTest,
  createIpaInteractiveSession,
  type IpaExecutionMode,
  type RequestedIpaMode,
  type IpaCheckStatus,
  type IpaTestCheck,
  type ConnectedIosDevice,
  type IpaInteractiveSession,
  type RunIpaTestOptions,
  type IpaTestReport,
} from './ipa-runner';

export * from './maestro-runner';
export * from './report-card';
export * from './compat-registry';
export * from './media-export';
export * from './deterministic-runtime';
export * from './a11y-auditor';

