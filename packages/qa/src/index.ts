/**
 * OpenPeach QA Infrastructure Entrypoint
 *
 * Exports the headless QARunner, Pixel-Diff grading harness,
 * Deterministic Network Replay tape, and Byte-Budget CI guard.
 */

export { QARunner } from '../../core/src/index';

export {
  compareRgbaBuffers,
  type PixelDiffOptions,
  type PixelDiffResult,
} from './pixel-diff';

export {
  NetworkReplayTape,
  type RecordedResponse,
  type RecordResponseInput,
  type NetworkReplayEntry,
  type NetworkReplayStats,
  type SerializedNetworkReplayTape,
  type ReplayFetchOptions,
} from './network-replay';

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
