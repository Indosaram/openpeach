export {
  detectFlutterProject,
  type FlutterProjectDetection,
} from './project-scanner.ts';
export {
  buildFlutterHostShimScript,
  buildFlutterHostShimTag,
  injectFlutterShimIntoHtml,
  type FlutterHostShimOptions,
} from './bridge-shim.ts';
export {
  FLUTTER_MOUNT_PREFIX,
  ensureFlutterWebBuild,
  resolveFlutterBinary,
  FlutterProjectAdapter,
  createFlutterProjectAdapter,
} from './flutter-adapter.ts';
