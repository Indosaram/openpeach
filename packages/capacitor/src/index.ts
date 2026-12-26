export {
  detectCapacitorProject,
  type CapacitorProjectDetection,
} from './project-scanner.ts';
export {
  buildCapacitorBridgeShimScript,
  buildCapacitorBridgeShimTag,
  injectCapacitorShimIntoHtml,
  rewriteSafeAreaEnv,
  type CapacitorBridgeShimOptions,
} from './bridge-shim.ts';
export {
  CAPACITOR_MOUNT_PREFIX,
  CapacitorProjectAdapter,
  createCapacitorProjectAdapter,
} from './capacitor-adapter.ts';
