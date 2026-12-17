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
  type PixelDiffOptions,
  type PixelDiffResult,
} from './pixel-diff';

export {
  NetworkReplayTape,
  NetworkReplayMissError,
  normalizeReplayUrl,
  hashReplayRequestBody,
  type ReplayRequestBody,
  type RecordedResponse,
  type RecordResponseInput,
  type NetworkReplayEntry,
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
  DEFAULT_VISUAL_DIFF_THRESHOLD,
  DEFAULT_GITHUB_API_BASE,
  VisualReportError,
  redactSecret,
  normalizeVisualReport,
  loadVisualReport,
  formatVisualRegressionMarkdown,
  resolvePrNumber,
  parsePrCommentArgs,
  postOrUpdateStickyPrComment,
  runPrCommentCli,
  type VisualRegressionAppEntry,
  type NormalizedVisualRegressionReport,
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
