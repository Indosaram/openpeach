import { dlopen, FFIType } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../../core/src/index.ts';
import {
  HBC_MAGIC_BYTES,
  compileJsToHbc,
  convertFabricTreeToSceneInput,
  extractFabricTextStrings,
  findHermesJsiHost,
  findHermesToolchain,
  inspectHbcCompatibility,
  inspectHbcSections,
  loadApkFonts,
  normalizeFabricColor,
  prefetchRemoteFabricImages,
  readHbcHeader,
  resolveAndroidDrawableFromApk,
  runHermesBytecode,
} from '../hermes-vm.ts';

const EVIDENCE_DIR = path.resolve(process.cwd(), '.omo/evidence/hermes-vm');
const LOCAL_JSI_HOST_BIN = path.resolve(
  process.cwd(),
  '.omo/work/jsi-host-build-local/openpeach-hermes-jsi-host',
);
const BUILT_JSI_HOST_BIN = fs.existsSync(LOCAL_JSI_HOST_BIN)
  ? LOCAL_JSI_HOST_BIN
  : path.resolve(process.cwd(), '.omo/work/jsi-host-build/openpeach-hermes-jsi-host');
const BUILT_HERMES_V98_BIN = path.resolve(process.cwd(), '.omo/work/hermes-v98-build/bin/hermes');
const ROCKETCHAT_BUNDLE_PATH = path.resolve(
  process.cwd(),
  '.omo/work/rocketchat-4.79.0/index.android.bundle',
);
const ROCKETCHAT_APK_PATH = path.resolve(process.cwd(), '.omo/work/rocketchat-4.79.0.apk');
const DETECTED_JSI_HOST = findHermesJsiHost(undefined, BUILT_JSI_HOST_BIN);
const DETECTED_JSI_HOST_V98 = findHermesJsiHost(98, BUILT_JSI_HOST_BIN);
const HAS_JSI_HOST = DETECTED_JSI_HOST !== null;
const HAS_ROCKETCHAT_PREREQS =
  fs.existsSync(ROCKETCHAT_BUNDLE_PATH) &&
  fs.existsSync(ROCKETCHAT_APK_PATH) &&
  DETECTED_JSI_HOST_V98 !== null;

describe('Zero-VM Meta Hermes .hbc Bytecode Runner', () => {
  test('locates verified Meta Hermes toolchain and ignores non-Meta binaries', () => {
    const info = findHermesToolchain();
    expect(info).not.toBeNull();
    expect(info?.hbcVersion).toBeGreaterThanOrEqual(90);
    expect(info?.hermescBin).not.toBeNull();
    expect(info?.hvmBin).not.toBeNull();
  });

  test('compiles real React Native AppRegistry app to genuine HBC bytecode and executes Zero-VM via Meta hvm -> SceneTree + Skia PNG', async () => {
    const rnAppSource = `
var RN = globalThis.ReactNative;
var React = globalThis.React;

function HermesCounterApp() {
  return React.createElement(
    RN.View,
    { testID: 'app_root', style: { flex: 1, backgroundColor: '#F5F7FA', padding: 20, gap: 14 } },
    React.createElement(
      RN.View,
      { testID: 'hero_card', style: { backgroundColor: '#1C2541', borderRadius: 16, padding: 20, gap: 6 } },
      React.createElement(
        RN.Text,
        { testID: 'hero_title', style: { color: '#FFFFFF', fontSize: 22, fontWeight: '700' } },
        'OpenPeach Hermes Zero-VM'
      ),
      React.createElement(
        RN.Text,
        { testID: 'hero_subtitle', style: { color: '#A5B4FC', fontSize: 14 } },
        'Executed natively in Meta Hermes HBC v96 (Zero Xcode)'
      )
    ),
    React.createElement(RN.TextInput, {
      testID: 'search_input',
      placeholder: 'Search Hermes bytecode modules...',
      value: 'hbc-v96-native-ok',
    }),
    React.createElement(RN.Button, {
      testID: 'run_btn',
      title: 'Execute Bytecode Check',
      style: { backgroundColor: '#10B981' },
    }),
    React.createElement(RN.Button, {
      testID: 'inspect_btn',
      title: 'Inspect HBC Header',
      style: { backgroundColor: '#3B82F6' },
    })
  );
}

RN.AppRegistry.registerComponent('HermesCounterApp', function() { return HermesCounterApp; });
`;

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    const hbcPath = path.join(EVIDENCE_DIR, 'app.hbc');
    const sceneOutPath = path.join(EVIDENCE_DIR, 'scene.json');
    const screenshotOutPath = path.join(EVIDENCE_DIR, 'screenshot.png');

    const compiled = await compileJsToHbc(rnAppSource, hbcPath, {
      withOpenPeachBridge: true,
      viewport: { width: 393, height: 852 },
    });

    expect(fs.existsSync(compiled.hbcPath)).toBe(true);
    expect(compiled.hbcVersion).toBeGreaterThanOrEqual(90);
    expect(compiled.byteLength).toBeGreaterThan(500);

    const header = readHbcHeader(compiled.hbcPath);
    expect(header.validMagic).toBe(true);
    expect(header.hbcVersion).toBe(compiled.hbcVersion);
    expect(header.functionCount).toBeGreaterThan(0);

    const compat = await inspectHbcCompatibility(compiled.hbcPath);
    expect(compat.validHbc).toBe(true);
    expect(compat.compatible).toBe(true);

    const sections = inspectHbcSections(compiled.hbcPath);
    expect(sections.ok).toBe(true);
    expect(sections.sectionsText.length).toBeGreaterThan(20);

    const run = await runHermesBytecode({
      hbcPath: compiled.hbcPath,
      appName: 'HermesCounterApp',
      sceneOutPath,
      screenshotOutPath,
    });

    expect(run.success).toBe(true);
    expect(run.zeroVm).toBe(true);
    expect(run.exitCode).toBe(0);
    expect(run.scene).not.toBeNull();
    expect(run.scene?.appKey).toBe('HermesCounterApp');
    expect(run.nodeCount).toBeGreaterThanOrEqual(6);
    expect(run.interactiveCount).toBe(3);
    expect(fs.existsSync(sceneOutPath)).toBe(true);
    expect(fs.existsSync(screenshotOutPath)).toBe(true);
    expect(run.screenshotBytes).toBeGreaterThan(2000);
  }, 30000);

  test('honestly detects HBC bytecode version mismatch (e.g. Rocket.Chat HBC v98 vs runtime v96)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hbc-v98-'));
    const v98Path = path.join(tmpDir, 'rocketchat-v98-header.hbc');
    const buf = Buffer.alloc(128, 0);
    HBC_MAGIC_BYTES.copy(buf, 0);
    buf.writeUInt32LE(98, 8);
    buf.writeUInt32LE(128, 32);
    buf.writeUInt32LE(42, 40);
    buf.writeUInt32LE(100, 52);
    fs.writeFileSync(v98Path, buf);

    try {
      const compat = await inspectHbcCompatibility(v98Path);
      expect(compat.validHbc).toBe(true);
      expect(compat.bundleHbcVersion).toBe(98);
      if (compat.runtimeHbcVersion !== 98) {
        expect(compat.compatible).toBe(false);
        expect(compat.reason).toContain('mismatch');
      }

      const res = await runHermesBytecode({ hbcPath: v98Path });
      if (compat.runtimeHbcVersion !== 98) {
        expect(res.success).toBe(false);
        expect(res.error).toContain('mismatch');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('honestly reports missing or version-mismatched native JSI host binary', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hbc-v999-'));
    const v999Path = path.join(tmpDir, 'synthetic-v999.hbc');
    const buf = Buffer.alloc(128, 0);
    HBC_MAGIC_BYTES.copy(buf, 0);
    buf.writeUInt32LE(999, 8);
    buf.writeUInt32LE(128, 32);
    buf.writeUInt32LE(1, 40);
    buf.writeUInt32LE(1, 52);
    fs.writeFileSync(v999Path, buf);

    try {
      const res = await runHermesBytecode({
        hbcPath: v999Path,
        useJsiHost: true,
        jsiHostBin: path.join(tmpDir, 'does-not-exist-jsi-host'),
      });
      expect(res.success).toBe(false);
      expect(res.jsiReport).toBeNull();
      expect(res.error).toContain('not found');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAS_JSI_HOST)(
    'executes small matching-version .hbc via native C++ JSI host and records Fabric calls',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      expect(tc).not.toBeNull();
      expect(tc?.hermescBin).not.toBeNull();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-smoke-'));
    const hbcPath = path.join(tmpDir, 'jsi-smoke.hbc');
    const jsSource = `
var apps = {};
globalThis.AppRegistry = {
  registerComponent: function(k, fn) { apps[k] = fn; },
  getAppKeys: function() { return Object.keys(apps); },
  runApplication: function(k, params) {
    nativeLoggingHook('jsi-smoke:' + k, 1);
    var unimpl = __turboModuleProxy('UnimplementedTestModule');
    if (unimpl !== null) throw new Error('Expected null for unimplemented module');
    var node = nativeFabricUIManager.createNode(11, 'RCTView', params.rootTag, { testID: 'jsi_root' });
    var set = nativeFabricUIManager.createChildSet(params.rootTag);
    nativeFabricUIManager.appendChildToSet(set, node);
    nativeFabricUIManager.completeRoot(params.rootTag, set);
  },
};
AppRegistry.registerComponent('JsiSmokeApp', function() { return null; });
`;

    try {
      const compiled = await compileJsToHbc(jsSource, hbcPath, {
        hermesBin: tc!.hermesBin,
      });
      expect(compiled.hbcVersion).toBe(jsiHost.hbcVersion);

      const res = await runHermesBytecode({
        hbcPath: compiled.hbcPath,
        useJsiHost: true,
        jsiHostBin: jsiHost.binPath,
        platform: 'android',
      });

      expect(res.success).toBe(true);
      expect(res.exitCode).toBe(0);
      expect(res.runtimeHbcVersion).toBe(jsiHost.hbcVersion);
      expect(res.jsiReport).not.toBeNull();
      expect(res.jsiReport?.levels.level1_bytecodeLoaded).toBe(true);
      expect(res.jsiReport?.levels.level2_globalEvalCompleted).toBe(true);
      expect(res.jsiReport?.levels.level3_appRegistryRegistered).toBe(true);
      expect(res.jsiReport?.levels.level4_runApplicationCompleted).toBe(true);
      expect(res.jsiReport?.levels.level5_uiCallsRecorded).toBe(true);
      expect(res.jsiReport?.registeredAppKeys).toEqual(['JsiSmokeApp']);
      expect(res.jsiReport?.unimplementedModules).toContain('UnimplementedTestModule');
      expect(res.jsiReport?.uiCalls.some((c) => c.surface === 'Fabric' && c.method === 'createNode')).toBe(true);
      expect(res.jsiReport?.uiCalls.some((c) => c.surface === 'Fabric' && c.method === 'completeRoot')).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30000);

  test.skipIf(!HAS_JSI_HOST)(
    'honestly fails level2 when a fatal exception is reported during global evaluation',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      expect(tc).not.toBeNull();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-fatal-'));
    const hbcPath = path.join(tmpDir, 'fatal-eval.hbc');
    const jsSource = `
var em = __turboModuleProxy('ExceptionsManager');
em.reportException({ message: 'Fatal boot crash', isFatal: true });
var apps = {};
globalThis.AppRegistry = {
  registerComponent: function(k, fn) { apps[k] = fn; },
  getAppKeys: function() { return Object.keys(apps); },
  runApplication: function() {},
};
AppRegistry.registerComponent('LogBox', function() { return null; });
`;
    try {
      const compiled = await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
      const res = await runHermesBytecode({
        hbcPath: compiled.hbcPath,
        useJsiHost: true,
        jsiHostBin: jsiHost.binPath,
        platform: 'android',
      });
      expect(res.success).toBe(false);
      expect(res.exitCode).not.toBe(0);
      expect(res.jsiReport?.hasFatalExceptions).toBe(true);
      expect(res.jsiReport?.levels.level1_bytecodeLoaded).toBe(true);
      expect(res.jsiReport?.levels.level2_globalEvalCompleted).toBe(false);
      expect(res.jsiReport?.levels.level3_appRegistryRegistered).toBe(false);
      expect(res.jsiReport?.levels.level4_runApplicationCompleted).toBe(false);
      expect(res.jsiReport?.levels.level5_uiCallsRecorded).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30000);

  test.skipIf(!HAS_JSI_HOST)(
    'never counts LogBox or pre-runApplication UI calls toward app levels 3-5',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      expect(tc).not.toBeNull();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-logbox-'));
    const hbcPath = path.join(tmpDir, 'logbox-only.hbc');
    const jsSource = `
nativeFabricUIManager.createNode(1, 'RCTView', 1, {});
var apps = {};
globalThis.AppRegistry = {
  registerComponent: function(k, fn) { apps[k] = fn; },
  getAppKeys: function() { return Object.keys(apps); },
  runApplication: function(k, params) {
    nativeFabricUIManager.createNode(2, 'RCTView', params.rootTag, {});
  },
};
AppRegistry.registerComponent('LogBox', function() { return null; });
`;
    try {
      const compiled = await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
      const res = await runHermesBytecode({
        hbcPath: compiled.hbcPath,
        useJsiHost: true,
        jsiHostBin: jsiHost.binPath,
        platform: 'android',
      });
      expect(res.success).toBe(false);
      expect(res.exitCode).not.toBe(0);
      expect(res.jsiReport?.registeredAppKeys).toEqual(['LogBox']);
      expect(res.jsiReport?.appKeys).toEqual([]);
      expect(res.jsiReport?.levels.level1_bytecodeLoaded).toBe(true);
      expect(res.jsiReport?.levels.level2_globalEvalCompleted).toBe(true);
      expect(res.jsiReport?.levels.level3_appRegistryRegistered).toBe(false);
      expect(res.jsiReport?.levels.level4_runApplicationCompleted).toBe(false);
      expect(res.jsiReport?.levels.level5_uiCallsRecorded).toBe(false);
      expect(res.jsiReport?.counts.runApplicationUiCalls).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30000);

  test.skipIf(!HAS_JSI_HOST)(
    'passes all resolveDevicePreset metrics (size, scale, physical size, insets) to native JSI host',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      expect(tc).not.toBeNull();

    const preset = resolveDevicePreset('iphone-17-pro');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-preset-'));
    const hbcPath = path.join(tmpDir, 'preset-check.hbc');
    const jsSource = `
var apps = {};
globalThis.AppRegistry = {
  registerComponent: function(k, fn) { apps[k] = fn; },
  getAppKeys: function() { return Object.keys(apps); },
  runApplication: function(k, params) {
    var di = __turboModuleProxy('DeviceInfo').getConstants().Dimensions;
    var sa = __turboModuleProxy('RNCSafeAreaContext').getConstants().initialWindowMetrics;
    var sb = __turboModuleProxy('StatusBarManager').getConstants();
    var payload = {
      width: di.window.width,
      height: di.window.height,
      scale: di.window.scale,
      physW: di.windowPhysicalPixels.width,
      physH: di.windowPhysicalPixels.height,
      insetTop: sa.insets.top,
      insetBottom: sa.insets.bottom,
      insetLeft: sa.insets.left,
      insetRight: sa.insets.right,
      statusBar: sb.HEIGHT,
    };
    var node = nativeFabricUIManager.createNode(1, 'RCTView', params.rootTag, payload);
    var set = nativeFabricUIManager.createChildSet(params.rootTag);
    nativeFabricUIManager.appendChildToSet(set, node);
    nativeFabricUIManager.completeRoot(params.rootTag, set);
  },
};
AppRegistry.registerComponent('PresetCheckApp', function() { return null; });
`;
    try {
      const compiled = await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
      const res = await runHermesBytecode({
        hbcPath: compiled.hbcPath,
        useJsiHost: true,
        jsiHostBin: jsiHost.binPath,
        device: 'iphone-17-pro',
      });
      expect(res.success).toBe(true);
      expect(res.exitCode).toBe(0);
      expect(res.jsiReport?.platform).toBe('ios');
      const createCall = res.jsiReport?.uiCalls.find((c) => c.method === 'createNode');
      expect(createCall).toBeDefined();
      expect(createCall?.args).toContain(`"width":${preset.width}`);
      expect(createCall?.args).toContain(`"height":${preset.height}`);
      expect(createCall?.args).toContain(`"scale":${preset.scale}`);
      expect(createCall?.args).toContain(`"physW":${preset.physicalWidth}`);
      expect(createCall?.args).toContain(`"physH":${preset.physicalHeight}`);
      expect(createCall?.args).toContain(`"insetTop":${preset.safeArea.top}`);
      expect(createCall?.args).toContain(`"insetBottom":${preset.safeArea.bottom}`);
      expect(createCall?.args).toContain(`"statusBar":${preset.statusBarHeight}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30000);

  test.skipIf(!HAS_JSI_HOST)(
    'requires every level (including level5 UI calls) for useJsiHost success and reports noopCalls',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      expect(tc).not.toBeNull();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-lvl5-'));
    const hbcPath = path.join(tmpDir, 'no-ui-calls.hbc');
    const jsSource = `
var apps = {};
globalThis.AppRegistry = {
  registerComponent: function(k, fn) { apps[k] = fn; },
  getAppKeys: function() { return Object.keys(apps); },
  runApplication: function() {
    __turboModuleProxy('ExceptionsManager').dismissRedbox();
  },
};
AppRegistry.registerComponent('NoUiApp', function() { return null; });
`;
    try {
      const compiled = await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
      const res = await runHermesBytecode({
        hbcPath: compiled.hbcPath,
        useJsiHost: true,
        jsiHostBin: jsiHost.binPath,
        device: 'pixel-9',
      });
      expect(res.success).toBe(false);
      expect(res.exitCode).not.toBe(0);
      expect(res.jsiReport?.levels.level4_runApplicationCompleted).toBe(true);
      expect(res.jsiReport?.levels.level5_uiCallsRecorded).toBe(false);
      expect(res.jsiReport?.usedNoops).toBe(true);
      expect(res.jsiReport?.levelsReachedWithNoops?.level4_runApplicationCompleted).toBe(true);
      expect(res.jsiReport?.noopCalls?.some((n) => n.module === 'ExceptionsManager' && n.method === 'dismissRedbox' && n.count === 1)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30000);

  test('converts Fabric shadow tree (including ARGB integer colors and nested text runs) into SceneNodeInput', () => {
    expect(normalizeFabricColor(-1)).toBe('#ffffff');
    expect(normalizeFabricColor(0)).toBe('transparent');
    expect(normalizeFabricColor(-14736599)).toBe('#1f2329');
    expect(normalizeFabricColor('#123456')).toBe('#123456');

    const scene = convertFabricTreeToSceneInput(
      {
        rootTag: 1,
        viewport: { width: 400, height: 800, scale: 2 },
        committedRootCount: 1,
        nodeCount: 6,
        children: [
          {
            reactTag: 2,
            viewName: 'RCTView',
            rootTag: 1,
            props: { flex: 1, backgroundColor: -1, paddingHorizontal: 16 },
            children: [
              {
                reactTag: 4,
                viewName: 'RCTText',
                rootTag: 1,
                props: { fontFamily: 'Inter-Bold', fontSize: 20, color: -14736599 },
                children: [
                  { reactTag: 6, viewName: 'RCTRawText', rootTag: 1, props: { text: 'Hello ' }, children: [] },
                  {
                    reactTag: 8,
                    viewName: 'RCTVirtualText',
                    rootTag: 1,
                    props: { fontSize: 14, color: -9670022 },
                    children: [
                      { reactTag: 10, viewName: 'RCTRawText', rootTag: 1, props: { text: 'World' }, children: [] },
                    ],
                  },
                ],
              },
              {
                reactTag: 12,
                viewName: 'AndroidTextInput',
                rootTag: 1,
                props: { testID: 'url-input', placeholder: 'Enter URL', borderWidth: 1, borderColor: -6380888 },
                children: [],
              },
              {
                reactTag: 14,
                viewName: 'RCTView',
                rootTag: 1,
                props: { display: 'none' },
                children: [],
              },
            ],
          },
        ],
      },
      { width: 400, height: 800 },
    );

    expect(scene.children?.length).toBe(1);
    const rootView = scene.children?.[0];
    expect(rootView?.style?.backgroundColor).toBe('#ffffff');
    expect(rootView?.style?.paddingLeft).toBe(16);
    expect(rootView?.style?.paddingRight).toBe(16);
    // display: none node filtered out -> only RCTText and AndroidTextInput remain
    expect(rootView?.children?.length).toBe(2);
    const textNode = rootView?.children?.[0];
    expect(textNode?.type).toBe('Text');
    expect(textNode?.text).toBe('Hello World');
    expect(textNode?.style?.fontWeight).toBe('700');
    expect(textNode?.style?.color).toBe('#1f2329');
    expect(textNode?.style?.textRuns?.length).toBe(2);
    const inputNode = rootView?.children?.[1];
    expect(inputNode?.type).toBe('TextInput');
    expect(inputNode?.testID).toBe('url-input');
    expect(inputNode?.accessibilityRole).toBe('textfield');
  });

  test('resolves Android drawables and registers bundled fonts from a generic APK archive', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-apk-res-'));
    const stageDir = path.join(tmpDir, 'stage');
    const extractDir = path.join(tmpDir, 'extract');
    const apkPath = path.join(tmpDir, 'sample-app.apk');

    try {
      const drawableDir = path.join(stageDir, 'res', 'drawable-mdpi-v4');
      const fontsDir = path.join(stageDir, 'assets', 'fonts');
      fs.mkdirSync(drawableDir, { recursive: true });
      fs.mkdirSync(fontsDir, { recursive: true });

      // Minimal valid 1x1 PNG
      const tinyPng = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
        'hex',
      );
      fs.writeFileSync(path.join(drawableDir, 'sample_brand_mark.png'), tinyPng);
      // Minimal valid TTF header bytes for registration check
      fs.writeFileSync(path.join(fontsDir, 'SampleBrand-Regular.ttf'), Buffer.from('000100000000000000000000', 'hex'));

      execFileSync('zip', ['-qr', apkPath, 'res', 'assets'], { cwd: stageDir });

      const resolved = resolveAndroidDrawableFromApk(apkPath, 'sample_brand_mark', 'xxhdpi', extractDir);
      expect(resolved).toBeDefined();
      expect(fs.existsSync(resolved!)).toBe(true);
      expect(fs.readFileSync(resolved!).equals(tinyPng)).toBe(true);

      // Unknown resource returns undefined
      expect(resolveAndroidDrawableFromApk(apkPath, 'nonexistent_asset', 'xxhdpi', extractDir)).toBeUndefined();

      // Convert a Fabric RCTImageView referencing the drawable resource name
      const scene = convertFabricTreeToSceneInput(
        {
          rootTag: 1,
          viewport: { width: 400, height: 800, scale: 2.625 },
          committedRootCount: 1,
          nodeCount: 2,
          children: [
            {
              reactTag: 2,
              viewName: 'RCTImageView',
              rootTag: 1,
              props: { src: [{ uri: 'sample_brand_mark', width: 120, height: 40 }] },
              children: [],
            },
          ],
        },
        { width: 400, height: 800, apkPath, resourceExtractDir: extractDir },
      );
      const imgNode = scene.children?.[0];
      expect(imgNode?.type).toBe('Image');
      expect(imgNode?.imagePath).toBe(resolved);

      const loadedFonts = loadApkFonts(apkPath);
      expect(loadedFonts).toContain('SampleBrand-Regular');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAS_JSI_HOST)(
    'reports app metadata unavailable when omitted instead of inventing defaults, and honors explicit CLI metadata',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      expect(tc).not.toBeNull();

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-meta-'));
      const hbcPath = path.join(tmpDir, 'meta-check.hbc');
      const jsSource = `
var apps = {};
globalThis.AppRegistry = {
  registerComponent: function(k, fn) { apps[k] = fn; },
  getAppKeys: function() { return Object.keys(apps); },
  runApplication: function(k, params) {
    var di = __turboModuleProxy('RNDeviceInfo');
    var c = di.getConstants();
    var payload = {
      appVersion: c.appVersion === undefined ? 'MISSING' : c.appVersion,
      buildNumber: c.buildNumber === undefined ? 'MISSING' : c.buildNumber,
      bundleId: c.bundleId === undefined ? 'MISSING' : c.bundleId,
    };
    var node = nativeFabricUIManager.createNode(1, 'RCTView', params.rootTag, payload);
    var set = nativeFabricUIManager.createChildSet(params.rootTag);
    nativeFabricUIManager.appendChildToSet(set, node);
    nativeFabricUIManager.completeRoot(params.rootTag, set);
  },
};
AppRegistry.registerComponent('MetaCheckApp', function() { return null; });
`;
      try {
        const compiled = await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });

        // 1. Omitted metadata: must NOT invent "0.0.0", "1", or "openpeach.host.app"
        const omittedRes = await runHermesBytecode({
          hbcPath: compiled.hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
        });
        expect(omittedRes.success).toBe(true);
        const omittedCall = omittedRes.jsiReport?.uiCalls.find((c) => c.method === 'createNode');
        expect(omittedCall?.args).toContain('"appVersion":"MISSING"');
        expect(omittedCall?.args).toContain('"buildNumber":"MISSING"');
        expect(omittedCall?.args).toContain('"bundleId":"MISSING"');
        expect(omittedCall?.args).not.toContain('0.0.0');
        expect(omittedCall?.args).not.toContain('openpeach.host.app');

        // 2. Explicit metadata: passed straight through
        const explicitRes = await runHermesBytecode({
          hbcPath: compiled.hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          appVersion: '3.14.1',
          buildNumber: '42099',
          bundleId: 'com.example.metaapp',
        });
        expect(explicitRes.success).toBe(true);
        const explicitCall = explicitRes.jsiReport?.uiCalls.find((c) => c.method === 'createNode');
        expect(explicitCall?.args).toContain('"appVersion":"3.14.1"');
        expect(explicitCall?.args).toContain('"buildNumber":"42099"');
        expect(explicitCall?.args).toContain('"bundleId":"com.example.metaapp"');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test('renders RNSScreenStackHeaderConfig through the general header path (hidden vs visible, 56dp height, back arrow)', () => {
    const findByTestId = (
      node: { testID?: string; children?: Array<{ testID?: string; children?: unknown[] }> },
      id: string,
    ): Record<string, unknown> | undefined => {
      if (node.testID === id) return node as unknown as Record<string, unknown>;
      for (const child of node.children ?? []) {
        const hit = findByTestId(
          child as { testID?: string; children?: Array<{ testID?: string; children?: unknown[] }> },
          id,
        );
        if (hit) return hit;
      }
      return undefined;
    };

    // 1. Hidden header config produces no header bar (0 height)
    const hiddenScene = convertFabricTreeToSceneInput(
      {
        rootTag: 1,
        viewport: { width: 400, height: 800, scale: 2 },
        committedRootCount: 1,
        nodeCount: 4,
        children: [
          {
            reactTag: 2,
            viewName: 'RNSScreenStack',
            rootTag: 1,
            props: {},
            children: [
              {
                reactTag: 3,
                viewName: 'RNSScreen',
                rootTag: 1,
                props: {},
                children: [
                  { reactTag: 4, viewName: 'RNSScreenContentWrapper', rootTag: 1, props: {}, children: [] },
                  {
                    reactTag: 5,
                    viewName: 'RNSScreenStackHeaderConfig',
                    rootTag: 1,
                    props: { hidden: true, title: 'HiddenScreen', backgroundColor: '#E4E7EA' },
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
      { width: 400, height: 800, scale: 2, platform: 'android', safeArea: { top: 40, right: 0, bottom: 20, left: 0 } },
    );
    expect(findByTestId(hiddenScene, 'rns-screen-stack-header')).toBeUndefined();

    // 2. Stack with root screen (no back arrow) + pushed screen (back arrow) + hideBackButton screen (no back arrow)
    const stackScene = convertFabricTreeToSceneInput(
      {
        rootTag: 1,
        viewport: { width: 400, height: 800, scale: 2 },
        committedRootCount: 1,
        nodeCount: 10,
        children: [
          {
            reactTag: 2,
            viewName: 'RNSScreenStack',
            rootTag: 1,
            props: {},
            children: [
              {
                reactTag: 3,
                viewName: 'RNSScreen',
                rootTag: 1,
                props: { testID: 'screen-root' },
                children: [
                  { reactTag: 4, viewName: 'RNSScreenContentWrapper', rootTag: 1, props: {}, children: [] },
                  {
                    reactTag: 5,
                    viewName: 'RNSScreenStackHeaderConfig',
                    rootTag: 1,
                    props: {
                      hidden: false,
                      title: 'Home',
                      backgroundColor: '#E4E7EA',
                      color: '#2F343D',
                      topInsetEnabled: true,
                    },
                    children: [],
                  },
                ],
              },
              {
                reactTag: 6,
                viewName: 'RNSScreen',
                rootTag: 1,
                props: { testID: 'screen-detail' },
                children: [
                  { reactTag: 7, viewName: 'RNSScreenContentWrapper', rootTag: 1, props: {}, children: [] },
                  {
                    reactTag: 8,
                    viewName: 'RNSScreenStackHeaderConfig',
                    rootTag: 1,
                    props: {
                      hidden: false,
                      hideBackButton: false,
                      title: 'Details',
                      backgroundColor: '#FFFFFF',
                      color: '#1F2329',
                      topInsetEnabled: false,
                    },
                    children: [],
                  },
                ],
              },
              {
                reactTag: 9,
                viewName: 'RNSScreen',
                rootTag: 1,
                props: { testID: 'screen-noback' },
                children: [
                  { reactTag: 10, viewName: 'RNSScreenContentWrapper', rootTag: 1, props: {}, children: [] },
                  {
                    reactTag: 11,
                    viewName: 'RNSScreenStackHeaderConfig',
                    rootTag: 1,
                    props: {
                      hidden: false,
                      hideBackButton: true,
                      title: 'Modal',
                      topInsetEnabled: false,
                    },
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
      { width: 400, height: 800, scale: 2, platform: 'android', safeArea: { top: 40, right: 0, bottom: 20, left: 0 } },
    );

    const rootScreen = findByTestId(stackScene, 'screen-root') as { children?: Array<{ testID?: string; style?: Record<string, unknown>; children?: unknown[] }> };
    const rootHeader = findByTestId(rootScreen, 'rns-screen-stack-header') as { style?: Record<string, unknown> };
    expect(rootHeader).toBeDefined();
    expect(rootHeader.style?.height).toBe(56 + 40);
    expect(rootHeader.style?.paddingTop).toBe(40);
    expect(rootHeader.style?.backgroundColor).toBe('#E4E7EA');
    expect(findByTestId(rootScreen, 'rns-header-back-button')).toBeUndefined();
    expect((findByTestId(rootScreen, 'rns-header-title') as { text?: string })?.text).toBe('Home');

    const detailScreen = findByTestId(stackScene, 'screen-detail') as { children?: Array<{ testID?: string; style?: Record<string, unknown>; children?: unknown[] }> };
    const detailHeader = findByTestId(detailScreen, 'rns-screen-stack-header') as { style?: Record<string, unknown> };
    expect(detailHeader).toBeDefined();
    expect(detailHeader.style?.height).toBe(56);
    expect(detailHeader.style?.paddingTop).toBe(0);
    const backBtn = findByTestId(detailScreen, 'rns-header-back-button') as {
      accessibilityRole?: string;
      children?: Array<{ text?: string; style?: Record<string, unknown> }>;
    };
    expect(backBtn).toBeDefined();
    expect(backBtn.accessibilityRole).toBe('button');
    expect(backBtn.children?.[0]?.text).toBe('←');
    expect(backBtn.children?.[0]?.style?.color).toBe('#1F2329');

    const noBackScreen = findByTestId(stackScene, 'screen-noback') as { children?: Array<{ testID?: string; children?: unknown[] }> };
    expect(findByTestId(noBackScreen, 'rns-screen-stack-header')).toBeDefined();
    expect(findByTestId(noBackScreen, 'rns-header-back-button')).toBeUndefined();

    // 3. backButtonInCustomView=true preserves the back arrow alongside a left subview,
    // and RCTImageView tintColor maps to contentsTintColor; TextInput placeholderTextColor maps to __placeholderColor.
    const customHeaderScene = convertFabricTreeToSceneInput(
      {
        rootTag: 1,
        viewport: { width: 400, height: 800, scale: 2 },
        committedRootCount: 1,
        nodeCount: 9,
        children: [
          {
            reactTag: 2,
            viewName: 'RNSScreenStack',
            rootTag: 1,
            props: {},
            children: [
              { reactTag: 3, viewName: 'RNSScreen', rootTag: 1, props: {}, children: [] },
              {
                reactTag: 4,
                viewName: 'RNSScreen',
                rootTag: 1,
                props: { testID: 'screen-custom-left' },
                children: [
                  {
                    reactTag: 5,
                    viewName: 'RNSScreenStackHeaderConfig',
                    rootTag: 1,
                    props: {
                      hidden: false,
                      backButtonInCustomView: true,
                      color: '#2F343D',
                      title: 'Custom',
                    },
                    children: [
                      {
                        reactTag: 6,
                        viewName: 'RNSScreenStackHeaderSubview',
                        rootTag: 1,
                        props: { type: 'left', testID: 'custom-left-slot' },
                        children: [
                          {
                            reactTag: 7,
                            viewName: 'RCTImageView',
                            rootTag: 1,
                            props: { testID: 'tinted-icon', tintColor: '#2F343D', width: 24, height: 24 },
                            children: [],
                          },
                        ],
                      },
                    ],
                  },
                  {
                    reactTag: 8,
                    viewName: 'AndroidTextInput',
                    rootTag: 1,
                    props: {
                      testID: 'placeholder-input',
                      placeholder: 'https://example.org',
                      placeholderTextColor: '#9EA2A8',
                      text: '',
                    },
                    children: [],
                  },
                ],
              },
            ],
          },
        ],
      },
      { width: 400, height: 800, scale: 2, platform: 'android' },
    );
    expect(findByTestId(customHeaderScene, 'rns-header-back-button')).toBeDefined();
    expect(findByTestId(customHeaderScene, 'custom-left-slot')).toBeDefined();
    const tintedIcon = findByTestId(customHeaderScene, 'tinted-icon') as { style?: Record<string, unknown> };
    expect(tintedIcon?.style?.contentsTintColor).toBe('#2F343D');
    const placeholderInput = findByTestId(customHeaderScene, 'placeholder-input') as {
      placeholder?: string;
      style?: Record<string, unknown>;
    };
    expect(placeholderInput?.placeholder).toBe('https://example.org');
    expect(placeholderInput?.style?.__placeholderColor).toBe('#9EA2A8');
  });

  test.skipIf(!HAS_JSI_HOST)(
    'omits typed-in host fallbacks when unset and forwards custom phone metrics, fontScale, and colorScheme',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      expect(tc).not.toBeNull();

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-host-audit-'));
      const hbcPath = path.join(tmpDir, 'host-audit.hbc');
      const jsSource = `
var apps = {};
globalThis.AppRegistry = {
  registerComponent: function(k, fn) { apps[k] = fn; },
  getAppKeys: function() { return Object.keys(apps); },
  runApplication: function(k, params) {
    var pc = __turboModuleProxy('PlatformConstants').getConstants();
    var di = __turboModuleProxy('RNDeviceInfo');
    var dic = di.getConstants();
    var fb = __turboModuleProxy('RNFBAppModule').getConstants();
    var fbOpts = fb.NATIVE_FIREBASE_APPS && fb.NATIVE_FIREBASE_APPS[0] ? fb.NATIVE_FIREBASE_APPS[0].options : {};
    var app = __turboModuleProxy('Appearance');
    var loc = __turboModuleProxy('RNLocalize');
    var dims = __turboModuleProxy('DeviceInfo').getConstants().Dimensions.window;
    var buildIdUnavailable = false;
    try { di.getBuildIdSync(); } catch (e) { buildIdUnavailable = String(e).indexOf('unavailable') !== -1; }
    var autoDateUnavailable = false;
    var autoDateVal = null;
    try { autoDateVal = loc.usesAutoDateAndTime(); } catch (e) { autoDateUnavailable = String(e).indexOf('unavailable') !== -1; }
    var autoTzUnavailable = false;
    var autoTzVal = null;
    try { autoTzVal = loc.usesAutoTimeZone(); } catch (e) { autoTzUnavailable = String(e).indexOf('unavailable') !== -1; }
    var numFmt = loc.getNumberFormatSettings();
    var payload = {
      serial: pc.Serial === undefined ? 'MISSING' : pc.Serial,
      fingerprint: pc.Fingerprint === undefined ? 'MISSING' : pc.Fingerprint,
      serverHost: pc.ServerHost === undefined ? 'MISSING' : pc.ServerHost,
      deviceId: dic.deviceId === undefined ? 'MISSING' : dic.deviceId,
      buildIdUnavailable: buildIdUnavailable,
      autoDateVal: autoDateVal,
      autoDateUnavailable: autoDateUnavailable,
      autoTzVal: autoTzVal,
      autoTzUnavailable: autoTzUnavailable,
      tempUnit: loc.getTemperatureUnit(),
      uses24h: loc.uses24HourClock(),
      usesMetric: loc.usesMetricSystem(),
      decSep: numFmt.decimalSeparator,
      grpSep: numFmt.groupingSeparator,
      fbAppId: fbOpts.appId,
      fbProjectId: fbOpts.projectId,
      fontScale: di.getFontScaleSync(),
      dimFontScale: dims.fontScale,
      dimWidth: Math.round(dims.width * 100) / 100,
      dimHeight: Math.round(dims.height * 100) / 100,
      dimScale: dims.scale,
      colorScheme: app.getColorScheme(),
    };
    var node = nativeFabricUIManager.createNode(1, 'RCTView', params.rootTag, payload);
    var set = nativeFabricUIManager.createChildSet(params.rootTag);
    nativeFabricUIManager.appendChildToSet(set, node);
    nativeFabricUIManager.completeRoot(params.rootTag, set);
  },
};
AppRegistry.registerComponent('HostAuditApp', function() { return null; });
`;
      try {
        const compiled = await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
        const res = await runHermesBytecode({
          hbcPath: compiled.hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          locale: 'de-DE',
          timezone: 'Europe/Berlin',
          physicalSize: { width: 1080, height: 2400 },
          scale: 3,
          safeArea: { top: 36, right: 0, bottom: 24, left: 0 },
          statusBarHeight: 36,
          fontScale: 1.25,
          colorScheme: 'dark',
        });
        expect(res.success).toBe(true);
        const props = res.fabricTree?.children?.[0]?.props as Record<string, unknown> | undefined;
        expect(props).toBeDefined();
        expect(props?.serial).toBe('MISSING');
        expect(props?.fingerprint).toBe('MISSING');
        expect(props?.serverHost).toBe('MISSING');
        expect(props?.deviceId).toBe('MISSING');
        expect(props?.buildIdUnavailable).toBe(true);
        if (process.platform === 'darwin') {
          const coreTime = dlopen(
            '/System/Library/PrivateFrameworks/CoreTime.framework/CoreTime',
            {
              TMIsAutomaticTimeEnabled: { args: [], returns: FFIType.bool },
              TMIsAutomaticTimeZoneEnabled: { args: [], returns: FFIType.bool },
            },
          );
          try {
            const expectedAutoDate = Boolean(coreTime.symbols.TMIsAutomaticTimeEnabled());
            const expectedAutoTz = Boolean(coreTime.symbols.TMIsAutomaticTimeZoneEnabled());
            expect(props?.autoDateUnavailable).toBe(false);
            expect(props?.autoTzUnavailable).toBe(false);
            expect(props?.autoDateVal).toBe(expectedAutoDate);
            expect(props?.autoTzVal).toBe(expectedAutoTz);
          } finally {
            coreTime.close();
          }
        } else {
          expect(props?.autoDateUnavailable).toBe(true);
          expect(props?.autoTzUnavailable).toBe(true);
        }

        // Cover the unavailable branch explicitly via injected boundary failure
        const unavailBoundaryPath = path.join(tmpDir, 'localize-unavail-boundary.json');
        fs.writeFileSync(
          unavailBoundaryPath,
          JSON.stringify({
            localize: {
              usesAutoDateAndTime: null,
              usesAutoTimeZone: null,
            },
          }),
          'utf8',
        );
        const unavailRes = await runHermesBytecode({
          hbcPath: compiled.hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          locale: 'de-DE',
          timezone: 'Europe/Berlin',
          systemBoundaryPath: unavailBoundaryPath,
        });
        expect(unavailRes.success).toBe(true);
        const unavailProps = unavailRes.fabricTree?.children?.[0]?.props as
          | Record<string, unknown>
          | undefined;
        expect(unavailProps?.autoDateUnavailable).toBe(true);
        expect(unavailProps?.autoTzUnavailable).toBe(true);
        expect(unavailProps?.autoDateVal).toBeNull();
        expect(unavailProps?.autoTzVal).toBeNull();
        expect(unavailRes.jsiReport?.unimplementedMethods ?? []).toContain(
          'RNLocalize.usesAutoDateAndTime',
        );
        expect(unavailRes.jsiReport?.unimplementedMethods ?? []).toContain(
          'RNLocalize.usesAutoTimeZone',
        );
        expect(props?.tempUnit).toBe('celsius');
        expect(props?.uses24h).toBe(true);
        expect(props?.usesMetric).toBe(true);
        expect(props?.decSep).toBe(',');
        expect(props?.grpSep).toBe('.');
        expect(props?.fbAppId).toBe('');
        expect(props?.fbProjectId).toBe('');
        expect(JSON.stringify(props)).not.toContain('openpeach');
        expect(props?.fontScale).toBe(1.25);
        expect(props?.dimFontScale).toBe(1.25);
        expect(props?.dimWidth).toBe(360);
        expect(props?.dimHeight).toBe(800);
        expect(props?.dimScale).toBe(3);
        expect(props?.colorScheme).toBe('dark');

        // Verify en-US derives Fahrenheit, 12-hour clock, imperial, and '.' / ',' separators
        const usRes = await runHermesBytecode({
          hbcPath: compiled.hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          locale: 'en-US',
          timezone: 'UTC',
        });
        expect(usRes.success).toBe(true);
        const usProps = usRes.fabricTree?.children?.[0]?.props as Record<string, unknown> | undefined;
        expect(usProps?.tempUnit).toBe('fahrenheit');
        expect(usProps?.uses24h).toBe(false);
        expect(usProps?.usesMetric).toBe(false);
        expect(usProps?.decSep).toBe('.');
        expect(usProps?.grpSep).toBe(',');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test.skipIf(!HAS_ROCKETCHAT_PREREQS)(
    'executes unmodified commercial Rocket.Chat 4.79.0 HBC v98 bundle via native JSI host and renders real screen to Skia PNG',
    async () => {
      const jsiHost = DETECTED_JSI_HOST_V98!;
      const header = readHbcHeader(ROCKETCHAT_BUNDLE_PATH);
      expect(header.validMagic).toBe(true);
      expect(header.hbcVersion).toBe(98);

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rc-test-'));
      const screenshotOutPath = path.join(tmpDir, 'rocketchat-screen.png');
      const treeOutPath = path.join(tmpDir, 'rocketchat-tree.json');
      const storageDir = path.join(tmpDir, 'storage');

      try {
        const res = await runHermesBytecode({
          hbcPath: ROCKETCHAT_BUNDLE_PATH,
          apkPath: ROCKETCHAT_APK_PATH,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          platform: 'android',
          device: 'pixel-9',
          storageDir,
          treeOutPath,
          screenshotOutPath,
          timeoutMs: 45000,
        });

        expect(res.bundleHbcVersion).toBe(98);
        expect(res.runtimeHbcVersion).toBe(98);
        expect(res.jsiReport).not.toBeNull();
        expect(res.jsiReport?.levels.level1_bytecodeLoaded).toBe(true);
        expect(res.jsiReport?.levels.level2_globalEvalCompleted).toBe(true);
        expect(res.jsiReport?.levels.level3_appRegistryRegistered).toBe(true);
        expect(res.jsiReport?.levels.level4_runApplicationCompleted).toBe(true);
        expect(res.jsiReport?.levels.level5_uiCallsRecorded).toBe(true);
        expect(res.jsiReport?.hasFatalExceptions).toBe(false);
        expect(res.jsiReport?.appKeys).toContain('RocketChatRN');
        expect(res.jsiReport?.invokedAppKey).toBe('RocketChatRN');
        expect(
          res.jsiReport?.uiCalls.some(
            (c) => c.surface === 'Fabric' && c.phase === 'runApplication' && c.method === 'createNode',
          ),
        ).toBe(true);
        expect(
          res.jsiReport?.uiCalls.some(
            (c) => c.surface === 'Fabric' && c.phase === 'runApplication' && c.method === 'completeRoot',
          ),
        ).toBe(true);
        expect(res.success).toBe(true);
        expect(res.exitCode).toBe(0);

        // Verify real committed screen tree (not just the outer shell)
        expect(res.fabricTree).not.toBeNull();
        expect(res.fabricTree?.nodeCount ?? 0).toBeGreaterThanOrEqual(20);
        expect(res.interactiveCount).toBeGreaterThanOrEqual(3);
        const texts = extractFabricTextStrings(res.fabricTree);
        expect(texts).toContain('Add workspace');
        expect(texts).toContain('Workspace URL');
        expect(texts).toContain('Connect');
        expect(texts).toContain('Apply certificate');
        expect(texts.some((t) => t.includes('4.79.0.110273'))).toBe(true);
        expect(texts.some((t) => t.includes('0.0.0.1'))).toBe(false);

        // Verify OpenPeach Skia PNG output
        expect(fs.existsSync(screenshotOutPath)).toBe(true);
        expect(res.screenshotBytes).toBeGreaterThan(5000);
        const pngHeader = fs.readFileSync(screenshotOutPath).subarray(0, 8);
        expect(Array.from(pngHeader)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    60000,
  );

  test('propagates fontVariant tabular-nums to fontTraits and ceils Android effective fontSize at fractional density', () => {
    const sampleTree = {
      rootTag: 1,
      committedRootCount: 1,
      nodeCount: 4,
      viewport: { width: 384, height: 853.3333333333334, scale: 2.8125 },
      children: [
        {
          reactTag: 2,
          viewName: 'Paragraph',
          rootTag: 1,
          props: { testID: 'tnum-text', fontSize: 13, fontVariant: ['tabular-nums'] },
          children: [
            { reactTag: 3, viewName: 'RawText', rootTag: 1, props: { text: 'Build: ' }, children: [] },
            { reactTag: 4, viewName: 'RawText', rootTag: 1, props: { text: '1.2.3' }, children: [] },
          ],
        },
      ],
    };

    const androidScene = convertFabricTreeToSceneInput(sampleTree, {
      width: 384,
      height: 853.3333333333334,
      scale: 2.8125,
      platform: 'android',
    });
    const androidNode = androidScene.children?.[0];
    expect(androidNode?.style?.fontTraits).toBe(2);
    expect(androidNode?.style?.fontSize).toBe(Math.ceil(13 * 2.8125) / 2.8125);
    expect(androidNode?.style?.textRuns?.length).toBe(2);
    expect(androidNode?.style?.textRuns?.[1]?.fontTraits).toBe(2);
    expect(androidNode?.style?.textRuns?.[1]?.fontSize).toBe(Math.ceil(13 * 2.8125) / 2.8125);

    const iosScene = convertFabricTreeToSceneInput(sampleTree, {
      width: 384,
      height: 853.3333333333334,
      scale: 2.8125,
      platform: 'ios',
    });
    const iosNode = iosScene.children?.[0];
    expect(iosNode?.style?.fontTraits).toBe(2);
    expect(iosNode?.style?.fontSize).toBe(13);
  });

  test('RNSScreenStack renders the topmost opaque screen and next-screen PNG differs from first screen', async () => {
    const { computeLayout, installSkiaTextMeasurer, renderSceneWithSkia, resolveDevicePreset } = await import(
      '../../../core/src/index.ts'
    );
    const { applyReactNativeFlexLayout, roundLayoutTreeToPixelGrid } = await import(
      '../../../react-native/src/rn-flex-layout.ts'
    );
    const device = resolveDevicePreset('galaxy-note20');
    const { width, height, scale, safeArea } = device;

    const firstTree = {
      rootTag: 1,
      viewport: { width, height, scale },
      committedRootCount: 1,
      nodeCount: 4,
      children: [
        {
          reactTag: 2,
          viewName: 'RNSScreenStack',
          rootTag: 1,
          props: { flex: 1 },
          children: [
            {
              reactTag: 3,
              viewName: 'RNSScreen',
              rootTag: 1,
              props: { activityState: 2, stackPresentation: 'push' },
              children: [
                {
                  reactTag: 4,
                  viewName: 'RCTView',
                  rootTag: 1,
                  props: { flex: 1, backgroundColor: '#CC2222' },
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    };

    const nextTree = {
      rootTag: 1,
      viewport: { width, height, scale },
      committedRootCount: 1,
      nodeCount: 6,
      children: [
        {
          reactTag: 2,
          viewName: 'RNSScreenStack',
          rootTag: 1,
          props: { flex: 1 },
          children: [
            firstTree.children[0]!.children[0]!,
            {
              reactTag: 5,
              viewName: 'RNSScreen',
              rootTag: 1,
              props: { activityState: 2, stackPresentation: 'push' },
              children: [
                {
                  reactTag: 6,
                  viewName: 'RCTView',
                  rootTag: 1,
                  props: { flex: 1, backgroundColor: '#1D74F5' },
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    };

    const firstScene = convertFabricTreeToSceneInput(firstTree, { width, height, scale, platform: 'android', safeArea });
    const nextScene = convertFabricTreeToSceneInput(nextTree, { width, height, scale, platform: 'android', safeArea });

    // Lower screen under an opaque pushed screen must be hidden (opacity 0); top screen visible.
    const nextStackChildren = nextScene.children?.[0]?.children ?? [];
    expect(nextStackChildren.length).toBe(2);
    expect(nextStackChildren[0]?.style?.opacity).toBe(0);
    expect(nextStackChildren[1]?.style?.opacity).not.toBe(0);
    expect(nextStackChildren[1]?.style?.position).toBe('absolute');

    const uninstall = await installSkiaTextMeasurer({ scale });
    try {
      const vp = { x: 0, y: 0, width, height };
      const renderTree = async (sceneInput: ReturnType<typeof convertFabricTreeToSceneInput>) => {
        const layout = roundLayoutTreeToPixelGrid(
          applyReactNativeFlexLayout(computeLayout(sceneInput, vp, { borderBox: true }), vp),
          scale,
        );
        return renderSceneWithSkia(layout, { device: device.id, width, height, scale });
      };
      const firstPng = (await renderTree(firstScene)).png;
      const nextPng = (await renderTree(nextScene)).png;
      expect(Buffer.compare(Buffer.from(firstPng), Buffer.from(nextPng))).not.toBe(0);
    } finally {
      uninstall();
    }
  });

  test.skipIf(!HAS_JSI_HOST)(
    'exercises real macOS/portable behaviour for implemented native modules (storage, db, crypto, network, device, gesture, UI, performance, feature flags) and honest unavailable reporting',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN) ?? findHermesToolchain();
      expect(tc).not.toBeNull();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-mod-behav-'));
      const storageDir = path.join(tmpDir, 'storage');

      // Spin up a real local HTTP server for Networking / ImageLoader / ExpoImage / ExponentFileSystem
      const png1x1 = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf00000201010018dd8d010000000049454e44ae426082',
        'hex',
      );
      const server = Bun.serve({
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/api/info') {
            return new Response(JSON.stringify({ ok: true, version: '7.0.0' }), {
              headers: {
                'content-type': 'application/json',
                'set-cookie': 'rc_sid=abc123; Path=/',
              },
            });
          }
          if (url.pathname === '/img.png') {
            return new Response(png1x1, { headers: { 'content-type': 'image/png' } });
          }
          return new Response('not-found', { status: 404 });
        },
      });

      const baseUrl = `http://127.0.0.1:${server.port}`;
      const jsPath = path.join(tmpDir, 'modules-test.js');
      fs.writeFileSync(
        jsPath,
        `
        var g = globalThis;
        var results = {};
        var tp = g.__turboModuleProxy;
        var nm = g.NativeModules || {};
        var expoMods = (g.expo && g.expo.modules) || {};
        function getMod(name) {
          return (tp && tp(name)) || nm[name] || expoMods[name];
        }

        // 1. Storage & Database (RNCAsyncStorage, RNC_AsyncSQLiteDBStorage, PlatformLocalStorage, WMDatabaseBridge, NitroModules/MMKV, ExponentFileSystem)
        var asyncStorage = getMod('RNCAsyncStorage');
        asyncStorage.multiSet([['k1', '{"a":1,"nested":{"x":1}}']], function() {
          asyncStorage.multiMerge([['k1', '{"b":2,"nested":{"y":2}}']], function() {
            asyncStorage.multiGet(['k1'], function(_err, rows) {
              results.asyncStorageMerged = rows && rows[0] ? JSON.parse(rows[0][1]) : null;
            });
          });
        });

        var sqliteStorage = getMod('RNC_AsyncSQLiteDBStorage');
        sqliteStorage.multiSet([['sk1', 'sval']], function() {
          sqliteStorage.multiGet(['sk1'], function(_err, rows) {
            results.sqliteStorageVal = rows && rows[0] ? rows[0][1] : null;
          });
        });

        var pls = getMod('PlatformLocalStorage');
        pls.setItem('pk1', 'pval');
        results.plsVal = pls.getItem('pk1');

        var wm = getMod('WMDatabaseBridge');
        results.wmRandomIds = typeof wm.getRandomIds === 'function' ? wm.getRandomIds() : '';
        var wmJsi = getMod('WMDatabaseJSIBridge');
        if (wmJsi && wmJsi.install) wmJsi.install();
        var wmAdapter = g.nativeWatermelonCreateAdapter && g.nativeWatermelonCreateAdapter('testdb');
        if (wmAdapter) {
          wmAdapter.initialize('testdb', 1);
          wmAdapter.setUpWithSchema('testdb', 'CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT);', 1);
          wmAdapter.batch([[0, 'items', 'INSERT INTO items (id, name) VALUES (?, ?)', [['1', 'alpha']]]]);
          results.wmRows = wmAdapter.query('items', 'SELECT id, name FROM items', []);
        }

        var nitroMod = getMod('NitroModules');
        if (nitroMod && nitroMod.install) nitroMod.install();
        var mmkvFactory = g.NitroModulesProxy && g.NitroModulesProxy.createHybridObject('MMKVFactory');
        var mmkv = mmkvFactory && mmkvFactory.createMMKV({ id: 'test-mmkv' });
        if (mmkv) {
          mmkv.set('mk', 'mval');
          results.mmkvVal = mmkv.getString('mk');
          results.mmkvHas = mmkv.contains('mk');
          mmkv.trim();
          results.mmkvChanged = typeof mmkv.checkContentChanged === 'function';
        }

        var fsMod = getMod('ExponentFileSystem');
        var testFileUri = 'file://${tmpDir.replace(/\\/g, '/')}/fs-test.txt';
        fsMod.writeAsStringAsync(testFileUri, 'hello-fs', {}).then(function() {
          return fsMod.readAsStringAsync(testFileUri, {});
        }).then(function(txt) {
          results.fsRead = txt;
        });

        // 2. Crypto & Keychain (SecureStorage, RNKeychainManager)
        var sec = getMod('SecureStorage');
        sec.getMMKVEncryptionKey().then(function(k) {
          results.secRandLen = k ? k.length : 0;
        });
        var kc = getMod('RNKeychainManager');
        kc.getSupportedBiometryType({}).then(function(bio) {
          results.kcBiometry = bio;
        });
        kc.setGenericPasswordForOptions({ service: 'rc-test' }, 'alice', 's3cr3t').then(function() {
          return kc.getGenericPasswordForOptions({ service: 'rc-test' });
        }).then(function(creds) {
          results.kcCreds = creds ? { u: creds.username, p: creds.password } : null;
        });

        // 3. Network, Cookies, Blob, NetInfo, ImageLoader, ExpoImage, SSLPinning
        var netInfo = getMod('RNCNetInfo');
        netInfo.getCurrentState(null).then(function(st) {
          results.netInfoConnected = st && typeof st.isConnected === 'boolean' ? st.isConnected : null;
        });
        var blobMod = getMod('BlobModule');
        results.blobHasConstants = !!(blobMod && blobMod.getConstants && blobMod.getConstants().BLOB_URI_SCHEME);
        var imgLoader = getMod('ImageLoader');
        imgLoader.getSize('${baseUrl}/img.png').then(function(sz) {
          results.imgSize = sz;
        });
        var cookieMgr = getMod('RNCookieManagerAndroid');
        cookieMgr.set('${baseUrl}', { name: 'c1', value: 'v1' }, false).then(function() {
          return cookieMgr.get('${baseUrl}', false);
        }).then(function(cookies) {
          results.cookieVal = cookies && cookies.c1 ? cookies.c1.value : null;
        });
        var sslPin = getMod('SSLPinning');
        sslPin.getCertificate('${baseUrl}').then(function(cert) {
          results.sslCertNull = cert === null;
        });

        // 4. Gestures (queue + flushOperations -> 0 no-ops), DeviceInfo, ExpoDevice, Clipboard, Performance, FeatureFlags, Worklets, Reanimated
        var gh = getMod('RNGestureHandlerModule');
        gh.install();
        gh.createGestureHandler('TapGestureHandler', 42, { numberOfTaps: 1 });
        gh.attachGestureHandler(42, 10, 0);
        gh.flushOperations();
        results.ghInstalled = true;

        var di = getMod('RNDeviceInfo');
        results.diIsTabletType = typeof di.isTablet;
        results.diTotalMem = di.getTotalMemorySync();

        var ed = getMod('ExpoDevice');
        results.edTotalMem = ed.totalMemory;

        var clip = getMod('RNCClipboard');
        clip.setString('copied-text');
        clip.getString().then(function(s) { results.clipVal = s; });

        var perf = getMod('NativePerformanceCxx');
        perf.reportMark('m1', 10);
        perf.reportMark('m2', 25);
        results.perfNow = perf.now() >= 0;

        var ff = getMod('NativeReactNativeFeatureFlagsCxx');
        results.ffFabric = ff.useFabricInterop();
        results.ffNativeCss = typeof ff.enableNativeCSSParsing() === 'boolean';

        // 5. Honest unavailable modules (absent-from-APK -> null; hardware-absent -> unavailable error/null)
        results.absentExpoObserve = tp('ExpoObserve');
        var notifee = getMod('NotifeeApiModule');
        notifee.displayNotification({}).then(function() {
          results.notifeeRejected = false;
        }, function() {
          results.notifeeRejected = true;
        });

        g.AppRegistry = {
          getAppKeys: function() { return ['ModTestApp']; },
          runApplication: function(_k, params) {
            setTimeout(function() {
              var ui = g.nativeFabricUIManager;
              var node = ui.createNode(2, 'RCTView', params.rootTag, results, {});
              var cs = ui.createChildSet(params.rootTag);
              ui.appendChildToSet(cs, node);
              ui.completeRoot(params.rootTag, cs);
            }, 300);
          }
        };
        `,
        'utf-8',
      );

      try {
        const jsSource = fs.readFileSync(jsPath, 'utf-8');
        const hbcPath = path.join(tmpDir, 'modules-test.hbc');
        const compiled = await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
        expect(compiled.byteLength).toBeGreaterThan(0);

        const res = await runHermesBytecode({
          hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir,
          timeoutMs: 30000,
        });

        expect(res.success).toBe(true);
        expect(res.jsiReport?.counts.noopCalls ?? 0).toBe(0);
        const props = res.fabricTree?.children?.[0]?.props as Record<string, unknown> | undefined;
        expect(props).toBeDefined();
        expect(props?.asyncStorageMerged).toEqual({ a: 1, b: 2, nested: { x: 1, y: 2 } });
        expect(props?.sqliteStorageVal).toBe('sval');
        expect(props?.plsVal).toBe('pval');
        expect(typeof props?.wmRandomIds).toBe('string');
        expect((props?.wmRandomIds as string).length).toBeGreaterThan(0);
        expect(props?.wmRows).toEqual([{ id: '1', name: 'alpha' }]);
        expect(props?.mmkvVal).toBe('mval');
        expect(props?.mmkvHas).toBe(true);
        expect(props?.mmkvChanged).toBe(true);
        expect(props?.fsRead).toBe('hello-fs');
        expect(Number(props?.secRandLen)).toBeGreaterThanOrEqual(32);
        expect(props?.kcBiometry).toBeNull();
        expect(props?.kcCreds).toEqual({ u: 'alice', p: 's3cr3t' });
        expect(typeof props?.netInfoConnected).toBe('boolean');
        expect(props?.blobHasConstants).toBe(true);
        expect(props?.imgSize).toEqual({ width: 1, height: 1 });
        expect(props?.cookieVal).toBe('v1');
        expect(props?.sslCertNull).toBe(true);
        expect(props?.ghInstalled).toBe(true);
        expect(props?.diIsTabletType).toBe('boolean');
        expect(Number(props?.diTotalMem)).toBeGreaterThan(0);
        expect(Number(props?.edTotalMem)).toBeGreaterThan(0);
        expect(props?.clipVal).toBe('copied-text');
        expect(props?.perfNow).toBe(true);
        expect(props?.ffFabric).toBe(true);
        expect(props?.ffNativeCss).toBe(true);
        expect(props?.absentExpoObserve).toBeNull();
        expect(props?.notifeeRejected).toBe(true);
      } finally {
        server.stop(true);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test.skipIf(!HAS_JSI_HOST)(
    'routes macOS system-boundary modules (browser, picker, camera, webview, notifications, haptics, audio, SSLPinning) through injected boundary without opening windows or sounds',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN) ?? findHermesToolchain();
      expect(tc).not.toBeNull();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-sysbound-'));
      const storageDir = path.join(tmpDir, 'storage');

      // Real 1x1 PNG file on disk so inspectImageFileMac reads genuine dimensions
      const samplePngPath = path.join(tmpDir, 'sample.png');
      fs.writeFileSync(
        samplePngPath,
        Buffer.from(
          '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf00000201010018dd8d010000000049454e44ae426082',
          'hex',
        ),
      );
      const boundaryPath = path.join(tmpDir, 'boundary.json');
      fs.writeFileSync(
        boundaryPath,
        JSON.stringify({
          browser: { type: 'opened', redirectUrl: 'rocketchat://auth?code=ok' },
          filePicker: { canceled: false, files: [{ path: samplePngPath, name: 'sample.png' }] },
          camera: { hasCamera: true, permission: 'granted', photoPath: samplePngPath },
          webView: { fileUploadSupported: true, title: 'InjectedTitle', evalResult: '42' },
          notifications: { status: 'granted', hasBundleIdentity: true },
          haptics: { ok: true },
          audio: { wiredHeadsetPluggedIn: true, defaultOutputName: 'TestHeadphones' },
        }),
        'utf-8',
      );

      const jsPath = path.join(tmpDir, 'boundary-test.js');
      fs.writeFileSync(
        jsPath,
        `
        var g = globalThis;
        var tp = g.__turboModuleProxy;
        var results = {};

        tp('ExpoHaptics').impactAsync('medium').then(function() { results.hapticsOk = true; });
        tp('ExpoWebBrowser').openBrowserAsync('https://open.rocket.chat').then(function(r) { results.browserType = r && r.type; });
        tp('ExpoDocumentPicker').getDocumentAsync({}).then(function(r) {
          results.docCanceled = r && r.canceled;
          results.docName = r && r.assets && r.assets[0] ? r.assets[0].name : null;
        });
        tp('RNCImageCropPicker').openPicker({ mediaType: 'photo' }).then(function(r) {
          results.cropWidth = r && r.width;
          results.cropHeight = r && r.height;
        });
        tp('ExpoCamera').getCameraPermissionsAsync().then(function(r) { results.camStatus = r && r.status; });
        tp('RNCWebViewModule').isFileUploadSupported().then(function(v) { results.wvUpload = v; });
        tp('InCallManager').getIsWiredHeadsetPluggedIn().then(function(v) { results.wiredHeadset = v && v.isWiredHeadsetPluggedIn; });
        tp('SoundManager').play('chime');
        results.soundPlayed = true;
        tp('ExpoNotificationPermissionsModule').getPermissionsAsync().then(function(r) { results.notifStatus = r && r.status; });
        tp('ExpoNotificationScheduler').scheduleNotificationAsync('n1', { title: 'Hi', body: 'There' }, null).then(function(id) {
          results.notifId = id;
          return tp('ExpoNotificationPresenter').getPresentedNotificationsAsync();
        }).then(function(list) {
          results.notifCount = Array.isArray(list) ? list.length : -1;
        });
        tp('SSLPinning').pickCertificate().then(function(p) { results.certPath = p; });

        g.AppRegistry = {
          getAppKeys: function() { return ['BoundApp']; },
          runApplication: function(_k, params) {
            setTimeout(function() {
              var ui = g.nativeFabricUIManager;
              var node = ui.createNode(2, 'RCTView', params.rootTag, results, {});
              var cs = ui.createChildSet(params.rootTag);
              ui.appendChildToSet(cs, node);
              ui.completeRoot(params.rootTag, cs);
            }, 200);
          }
        };
        `,
        'utf-8',
      );

      try {
        const hbcPath = path.join(tmpDir, 'boundary-test.hbc');
        await compileJsToHbc(fs.readFileSync(jsPath, 'utf-8'), hbcPath, { hermesBin: tc!.hermesBin });
        const res = await runHermesBytecode({
          hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir,
          systemBoundaryPath: boundaryPath,
          timeoutMs: 15000,
        });

        expect(res.success).toBe(true);
        expect(res.jsiReport?.counts.noopCalls ?? -1).toBe(0);
        const props = res.fabricTree?.children?.[0]?.props as Record<string, unknown> | undefined;
        expect(props?.hapticsOk).toBe(true);
        expect(props?.browserType).toBe('opened');
        expect(props?.docCanceled).toBe(false);
        expect(props?.docName).toBe('sample.png');
        expect(props?.cropWidth).toBe(1);
        expect(props?.cropHeight).toBe(1);
        expect(props?.camStatus).toBe('granted');
        expect(props?.wvUpload).toBe(true);
        expect(props?.wiredHeadset).toBe(true);
        expect(props?.soundPlayed).toBe(true);
        expect(props?.notifStatus).toBe('granted');
        expect(props?.notifId).toBe('n1');
        expect(props?.notifCount).toBe(1);
        expect(props?.certPath).toBe(samplePngPath);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test.skipIf(!HAS_JSI_HOST)(
    'records noopCalls for unsupported native methods and runs real clipboard listener + keyboard focus state with 0 noopCalls',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN) ?? findHermesToolchain();
      expect(tc).not.toBeNull();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-noop-audit-'));
      const storageDir = path.join(tmpDir, 'storage');

      const jsPath = path.join(tmpDir, 'noop-test.js');
      fs.writeFileSync(
        jsPath,
        `
        var g = globalThis;
        var tp = g.__turboModuleProxy;
        var results = { clipEvents: 0 };

        // Hook RCTDeviceEventEmitter to observe RNCClipboard_TEXT_CHANGED
        g.__fbBatchedBridge = {
          callFunctionReturnFlushedQueue: function(mod, method, args) {
            if (mod === 'RCTDeviceEventEmitter' && method === 'emit' && args && args[0] === 'RNCClipboard_TEXT_CHANGED') {
              results.clipEvents = results.clipEvents + 1;
            }
          }
        };

        // 1. Real Mac-capable methods: clipboard listener + keyboard focus/dismiss/translucent
        var clip = tp('RNCClipboard');
        clip.setListener();
        clip.setString('hello-clip');
        clip.removeListener();

        var kb = tp('KeyboardController');
        kb.setTranslucent(true);
        kb.setFocusTo('next');
        kb.dismiss(false);

        // 2. Known unsupported methods that MUST be recorded in noopCalls
        kb.preload();
        tp('ExpoWebBrowser').warmUpAsync();
        tp('RNCallKeep').endAllCalls();

        g.AppRegistry = {
          getAppKeys: function() { return ['NoopAuditApp']; },
          runApplication: function(_k, params) {
            setTimeout(function() {
              var ui = g.nativeFabricUIManager;
              var node = ui.createNode(2, 'RCTView', params.rootTag, results, {});
              var cs = ui.createChildSet(params.rootTag);
              ui.appendChildToSet(cs, node);
              ui.completeRoot(params.rootTag, cs);
            }, 150);
          }
        };
        `,
        'utf-8',
      );

      try {
        const hbcPath = path.join(tmpDir, 'noop-test.hbc');
        await compileJsToHbc(fs.readFileSync(jsPath, 'utf-8'), hbcPath, { hermesBin: tc!.hermesBin });
        const res = await runHermesBytecode({
          hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir,
          timeoutMs: 15000,
        });

        expect(res.success).toBe(true);
        const props = res.fabricTree?.children?.[0]?.props as Record<string, unknown> | undefined;
        expect(props?.clipEvents).toBeGreaterThanOrEqual(1);
        expect(res.jsiReport?.counts.noopCalls).toBeGreaterThanOrEqual(3);
        const noopKeys = (res.jsiReport?.noopCalls ?? []).map((n) => `${n.module}.${n.method}`);
        expect(noopKeys).toContain('KeyboardController.preload');
        expect(noopKeys).toContain('KeyboardController.setTranslucent');
        expect(noopKeys).toContain('ExpoWebBrowser.warmUpAsync');
        expect(noopKeys).toContain('RNCallKeep.endAllCalls');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test('prefetchRemoteFabricImages downloads HTTP image and draws it via Skia renderer', async () => {
    const { computeLayout, installSkiaTextMeasurer, renderSceneWithSkia } = await import(
      '../../../core/src/index.ts'
    );
    const { applyReactNativeFlexLayout, roundLayoutTreeToPixelGrid } = await import(
      '../../../react-native/src/rn-flex-layout.ts'
    );
    // Solid red 1x1 PNG (RGBA 255, 0, 0, 255)
    const redPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082',
      'hex',
    );
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response(redPng, { headers: { 'content-type': 'image/png' } });
      },
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-remote-img-'));
    try {
      const url = `http://127.0.0.1:${server.port}/logo.png`;
      const tree = {
        rootTag: 1,
        committedRootCount: 1,
        nodeCount: 2,
        viewport: { width: 100, height: 100, scale: 1 },
        children: [
          {
            reactTag: 2,
            viewName: 'ViewManagerAdapter_ExpoImage',
            rootTag: 1,
            props: {
              source: [{ uri: url }],
              width: 60,
              height: 60,
              contentFit: 'cover',
            },
            children: [],
          },
        ],
      };
      const { resolved: remoteImages, failures } = await prefetchRemoteFabricImages(tree, tmpDir);
      expect(failures).toEqual([]);
      expect(remoteImages.has(url)).toBe(true);
      expect(fs.existsSync(remoteImages.get(url)!)).toBe(true);

      const scene = convertFabricTreeToSceneInput(tree, {
        width: 100,
        height: 100,
        scale: 1,
        platform: 'android',
        remoteImages,
      });
      const imgNode = scene.children?.[0];
      expect(imgNode?.type).toBe('Image');
      expect(imgNode?.imagePath).toBe(remoteImages.get(url));

      await installSkiaTextMeasurer();
      const layout = computeLayout(scene, { x: 0, y: 0, width: 100, height: 100 });
      applyReactNativeFlexLayout(layout, { x: 0, y: 0, width: 100, height: 100 });
      roundLayoutTreeToPixelGrid(layout, 1);
      const rendered = await renderSceneWithSkia(layout, { width: 100, height: 100, scale: 1 });
      expect(rendered.png.length).toBeGreaterThan(100);
    } finally {
      server.stop(true);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('prefetchRemoteFabricImages records 404, empty body, unknown format, sanitizes URLs, skips caching failures, and bypasses cache when headers are present', async () => {
    const redPng = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082',
      'hex',
    );
    const hitCounts: Record<string, number> = {};
    const seenAuthHeaders: string[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        hitCounts[u.pathname] = (hitCounts[u.pathname] ?? 0) + 1;
        const auth = req.headers.get('authorization');
        if (auth) seenAuthHeaders.push(auth);
        if (u.pathname === '/missing.png') {
          return new Response('not found', { status: 404, statusText: 'Not Found' });
        }
        if (u.pathname === '/empty.png') {
          return new Response(new Uint8Array(0), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (u.pathname === '/unknown.bin') {
          return new Response('hello world plain text', { status: 200, headers: { 'content-type': 'text/plain' } });
        }
        if (u.pathname === '/ok.png') {
          return new Response(redPng, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response('unexpected', { status: 500 });
      },
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-remote-img-fail-'));
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const missingUrl = `${base}/missing.png?token=secret-query-123`;
      const emptyUrl = `${base}/empty.png?sig=secret-sig`;
      const unknownUrl = `${base}/unknown.bin?apiKey=secret-key`;
      const okUrl = `${base}/ok.png`;

      const tree = {
        rootTag: 1,
        committedRootCount: 1,
        nodeCount: 5,
        viewport: { width: 100, height: 100, scale: 1 },
        children: [
          {
            reactTag: 2,
            viewName: 'RCTImageView',
            rootTag: 1,
            props: { source: [{ uri: missingUrl, headers: { Authorization: 'Bearer secret-hdr-token' } }] },
            children: [],
          },
          {
            reactTag: 3,
            viewName: 'RCTImageView',
            rootTag: 1,
            props: { source: [{ uri: emptyUrl }] },
            children: [],
          },
          {
            reactTag: 4,
            viewName: 'RCTImageView',
            rootTag: 1,
            props: { source: [{ uri: unknownUrl }] },
            children: [],
          },
          {
            reactTag: 5,
            viewName: 'ViewManagerAdapter_ExpoImage',
            rootTag: 1,
            props: { source: [{ uri: okUrl }] },
            children: [],
          },
        ],
      };

      const first = await prefetchRemoteFabricImages(tree, tmpDir);
      expect(first.resolved.size).toBe(1);
      expect(first.resolved.has(okUrl)).toBe(true);
      expect(first.failures.length).toBe(3);

      const byUrl = new Map(first.failures.map((f) => [f.url, f.reason]));
      expect(byUrl.get(`${base}/missing.png`)).toContain('404');
      expect(byUrl.get(`${base}/empty.png`)).toContain('empty');
      expect(byUrl.get(`${base}/unknown.bin`)).toContain('unknown');

      // Sanitization: no query string, headers, or tokens leaked in recorded failures
      for (const f of first.failures) {
        expect(f.url).not.toContain('?');
        expect(f.url).not.toContain('secret-');
        expect(f.reason).not.toContain('secret-');
        expect(f.reason).not.toContain('Bearer');
      }

      // Failures must not be cached: running again hits the failing endpoints again, while unauthenticated ok.png uses cache
      const second = await prefetchRemoteFabricImages(tree, tmpDir);
      expect(second.failures.length).toBe(3);
      expect(hitCounts['/missing.png']).toBe(2);
      expect(hitCounts['/empty.png']).toBe(2);
      expect(hitCounts['/unknown.bin']).toBe(2);
      expect(hitCounts['/ok.png']).toBe(1);

      // Request carrying headers must NOT reuse the unauthenticated cached file
      const authedTree = {
        rootTag: 1,
        committedRootCount: 1,
        nodeCount: 2,
        viewport: { width: 100, height: 100, scale: 1 },
        children: [
          {
            reactTag: 10,
            viewName: 'RCTImageView',
            rootTag: 1,
            props: { source: [{ uri: okUrl, headers: { Authorization: 'Bearer user-a' } }] },
            children: [],
          },
        ],
      };
      const authed = await prefetchRemoteFabricImages(authedTree, tmpDir);
      expect(authed.failures).toEqual([]);
      expect(authed.resolved.has(okUrl)).toBe(true);
      expect(hitCounts['/ok.png']).toBe(2);
      expect(seenAuthHeaders).toContain('Bearer user-a');
    } finally {
      server.stop(true);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAS_JSI_HOST)(
    'runHermesBytecode reports remoteImageFailures in jsiReport, jsonReportOutPath, and console.warn while continuing layout',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN) ?? findHermesToolchain();
      expect(tc?.hermescBin).toBeTruthy();

      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          return new Response('not found', { status: 404, statusText: 'Not Found' });
        },
      });
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hermes-img-warn-'));
      const origWarn = console.warn;
      const warnings: string[] = [];
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
      };
      try {
        const failUrl = `http://127.0.0.1:${server.port}/broken-avatar.png?token=do-not-leak`;
        const js = `
          var apps = {};
          globalThis.AppRegistry = {
            registerComponent: function(k, fn) { apps[k] = fn; },
            getAppKeys: function() { return Object.keys(apps); },
            runApplication: function(k, params) {
              var img = nativeFabricUIManager.createNode(2, 'RCTImageView', params.rootTag, {
                width: 48,
                height: 48,
                source: [{ uri: ${JSON.stringify(failUrl)}, headers: { Authorization: 'Bearer nope' } }]
              });
              var set = nativeFabricUIManager.createChildSet(params.rootTag);
              nativeFabricUIManager.appendChildToSet(set, img);
              nativeFabricUIManager.completeRoot(params.rootTag, set);
            },
          };
          AppRegistry.registerComponent('ImgFailApp', function() { return null; });
        `;
        const hbcPath = path.join(tmpDir, 'img-fail.hbc');
        const shotPath = path.join(tmpDir, 'img-fail.png');
        const reportPath = path.join(tmpDir, 'img-fail-report.json');
        compileJsToHbc(js, hbcPath, {
          withOpenPeachBridge: false,
          hermesBin: tc!.hermescBin!,
        });

        const res = await runHermesBytecode({
          hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          platform: 'android',
          device: 'galaxy-note20',
          screenshotOutPath: shotPath,
          jsonReportOutPath: reportPath,
        });

        expect(res.success).toBe(true);
        expect(res.screenshotBytes).toBeGreaterThan(100);
        expect(res.remoteImageFailures?.length).toBe(1);
        expect(res.remoteImageFailures?.[0]?.url).toBe(`http://127.0.0.1:${server.port}/broken-avatar.png`);
        expect(res.remoteImageFailures?.[0]?.reason).toContain('404');
        expect(res.jsiReport?.counts.remoteImageFailures).toBe(1);
        expect(res.jsiReport?.remoteImageFailures).toEqual(res.remoteImageFailures);

        const writtenReport = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
        expect(writtenReport.counts.remoteImageFailures).toBe(1);
        expect(writtenReport.remoteImageFailures).toEqual(res.remoteImageFailures);

        const imgWarnings = warnings.filter((w) => w.includes('broken-avatar.png'));
        expect(imgWarnings.length).toBe(1);
        expect(imgWarnings[0]).toContain('404');
        expect(imgWarnings[0]).not.toContain('do-not-leak');
        expect(imgWarnings[0]).not.toContain('Bearer');
      } finally {
        console.warn = origWarn;
        server.stop(true);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test.skipIf(!HAS_JSI_HOST)(
    'NativeAnimatedModule.queueAndExecuteBatchedOperations matches equivalent single calls with 0 noopCalls',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN) ?? findHermesToolchain();
      expect(tc).not.toBeNull();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-anim-batch-'));
      const storageDir = path.join(tmpDir, 'storage');

      const jsSource = `
      var g = globalThis;
      var anim = g.__turboModuleProxy('NativeAnimatedModule');
      var results = {};

      // Single-call path: nodes 10, 11, 12
      anim.createAnimatedNode(10, { type: 'value', value: 10, offset: 2 });
      anim.createAnimatedNode(11, { type: 'value', value: 5, offset: 0 });
      anim.createAnimatedNode(12, { type: 'value', value: 40, offset: 5 });
      anim.connectAnimatedNodes(10, 11);
      anim.setAnimatedNodeValue(10, 20);
      anim.setAnimatedNodeOffset(10, 3);
      anim.flattenAnimatedNodeOffset(10);
      anim.startAnimatingNode(1, 11, { type: 'timing', toValue: 7, duration: 100 }, function() {});
      anim.extractAnimatedNodeOffset(12);
      anim.setAnimatedNodeValue(12, 10);
      anim.getValue(10, function(v) { results.single10 = v; });
      anim.getValue(11, function(v) { results.single11 = v; });
      anim.getValue(12, function(v) { results.single12 = v; });
      anim.dropAnimatedNode(12);
      anim.getValue(12, function(v) { results.single12AfterDrop = v; });

      // Batched path: nodes 20, 21, 22 using React Native NativeAnimatedModule.java BatchExecutionOpCodes
      // 1=CREATE, 3=GET_VALUE, 6=CONNECT, 8=START_ANIM, 10=SET_VALUE, 11=SET_OFFSET, 12=FLATTEN, 13=EXTRACT, 17=DROP
      anim.queueAndExecuteBatchedOperations([
        1, 20, { type: 'value', value: 10, offset: 2 },
        1, 21, { type: 'value', value: 5, offset: 0 },
        1, 22, { type: 'value', value: 40, offset: 5 },
        6, 20, 21,
        10, 20, 20,
        11, 20, 3,
        12, 20,
        8, 2, 21, { type: 'timing', toValue: 7, duration: 100 }, function() {},
        13, 22,
        10, 22, 10,
        3, 20, function(v) { results.batch20 = v; },
        3, 21, function(v) { results.batch21 = v; },
        3, 22, function(v) { results.batch22 = v; },
        17, 22,
        3, 22, function(v) { results.batch22AfterDrop = v; },
      ]);

      g.AppRegistry = {
        getAppKeys: function() { return ['AnimBatchApp']; },
        runApplication: function(_k, params) {
          var ui = g.nativeFabricUIManager;
          var node = ui.createNode(2, 'RCTView', params.rootTag, results, {});
          var cs = ui.createChildSet(params.rootTag);
          ui.appendChildToSet(cs, node);
          ui.completeRoot(params.rootTag, cs);
        },
      };
      `;

      try {
        const hbcPath = path.join(tmpDir, 'anim-batch.hbc');
        await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
        const res = await runHermesBytecode({
          hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir,
          timeoutMs: 15000,
        });
        expect(res.success).toBe(true);
        expect(res.jsiReport?.counts.noopCalls).toBe(0);
        const props = res.fabricTree?.children?.[0]?.props as Record<string, unknown> | undefined;
        expect(props?.single10).toBe(23);
        expect(props?.single11).toBe(7);
        expect(props?.single12).toBe(55);
        expect(props?.single12AfterDrop).toBe(0);
        expect(props?.batch20).toBe(props?.single10);
        expect(props?.batch21).toBe(props?.single11);
        expect(props?.batch22).toBe(props?.single12);
        expect(props?.batch22AfterDrop).toBe(props?.single12AfterDrop);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test.skipIf(!HAS_JSI_HOST)(
    'KeyboardController.viewPositionInWindow computes committed frame, InCallManager/VoipModule use injected boundary, and stored-only methods record noopCalls',
    async () => {
      const jsiHost = DETECTED_JSI_HOST!;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN) ?? findHermesToolchain();
      expect(tc).not.toBeNull();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-rcm-final-'));
      const storageDir = path.join(tmpDir, 'storage');
      const boundaryPath = path.join(tmpDir, 'boundary.json');
      fs.writeFileSync(
        boundaryPath,
        JSON.stringify({
          audio: { wiredHeadsetPluggedIn: false, defaultOutputName: 'InjectedSpeaker' },
        }),
        'utf-8',
      );

      const jsSource = `
      var g = globalThis;
      var tp = g.__turboModuleProxy;
      var results = {};

      g.AppRegistry = {
        getAppKeys: function() { return ['FinalVerifyApp']; },
        runApplication: function(_k, params) {
          var ui = g.nativeFabricUIManager;
          // Commit a parent (paddingLeft: 16, paddingTop: 40) + child (marginLeft: 10, marginTop: 20, width: 120, height: 48)
          var child = ui.createNode(42, 'RCTView', params.rootTag, { marginLeft: 10, marginTop: 20, width: 120, height: 48 }, {});
          var parent = ui.createNode(41, 'RCTView', params.rootTag, { paddingLeft: 16, paddingTop: 40, width: 300, height: 200 }, {});
          ui.appendChild(parent, child);
          var rootCs = ui.createChildSet(params.rootTag);
          ui.appendChildToSet(rootCs, parent);
          ui.completeRoot(params.rootTag, rootCs);

          // 1. KeyboardController.viewPositionInWindow on committed tag 42
          tp('KeyboardController').viewPositionInWindow(42).then(function(pos) {
            results.kbX = pos.x;
            results.kbY = pos.y;
            results.kbW = pos.width;
            results.kbH = pos.height;
          });

          // 2. InCallManager keepScreenOn + ringtone/ringback + VoipModule ringback (through injected boundary)
          var icm = tp('InCallManager');
          icm.setKeepScreenOn(true);
          icm.setKeepScreenOn(false);
          icm.startRingtone('_DEFAULT_');
          icm.stopRingtone();
          icm.startRingback('_DTMF_');
          icm.stopRingback();
          var voip = tp('VoipModule');
          voip.startRingback();
          voip.stopRingback();
          results.callsDone = true;

          // 3. Stored-only methods must record noopCalls
          tp('AccessibilityInfo').setAccessibilityFocus(42);
          tp('RNGestureHandlerModule').handleSetJSResponder(42, true);
          tp('RNGestureHandlerModule').handleClearJSResponder();
          tp('BlobModule').addNetworkingHandler();
          tp('BlobModule').addWebSocketHandler(1);
          tp('BlobModule').removeWebSocketHandler(1);
          tp('ImageLoader').abortRequest(99);

          setTimeout(function() {
            var outNode = ui.createNode(99, 'RCTView', params.rootTag, results, {});
            var outCs = ui.createChildSet(params.rootTag);
            ui.appendChildToSet(outCs, outNode);
            ui.completeRoot(params.rootTag, outCs);
          }, 150);
        },
      };
      `;

      try {
        const hbcPath = path.join(tmpDir, 'rcm-final.hbc');
        await compileJsToHbc(jsSource, hbcPath, { hermesBin: tc!.hermesBin });
        const res = await runHermesBytecode({
          hbcPath,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir,
          systemBoundaryPath: boundaryPath,
          timeoutMs: 15000,
        });
        expect(res.success).toBe(true);
        const props = res.fabricTree?.children?.[0]?.props as Record<string, unknown> | undefined;
        expect(props?.kbX).toBe(26);
        expect(props?.kbY).toBe(60);
        expect(props?.kbW).toBe(120);
        expect(props?.kbH).toBe(48);
        expect(props?.callsDone).toBe(true);

        const noopKeys = (res.jsiReport?.noopCalls ?? []).map((n) => `${n.module}.${n.method}`);
        expect(noopKeys).toContain('AccessibilityInfo.setAccessibilityFocus');
        expect(noopKeys).not.toContain('RNGestureHandlerModule.handleSetJSResponder');
        expect(noopKeys).not.toContain('RNGestureHandlerModule.handleClearJSResponder');
        expect(noopKeys).not.toContain('BlobModule.addNetworkingHandler');
        expect(noopKeys).not.toContain('BlobModule.addWebSocketHandler');
        expect(noopKeys).not.toContain('BlobModule.removeWebSocketHandler');
        expect(noopKeys).not.toContain('ImageLoader.abortRequest');
        // None of KeyboardController.viewPositionInWindow, InCallManager, or VoipModule ringback should be noop
        expect(noopKeys).not.toContain('KeyboardController.viewPositionInWindow');
        expect(noopKeys).not.toContain('InCallManager.setKeepScreenOn');
        expect(noopKeys).not.toContain('InCallManager.startRingtone');
        expect(noopKeys).not.toContain('InCallManager.startRingback');
        expect(noopKeys).not.toContain('VoipModule.startRingback');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test(
    'Mac-capable modules: ImageLoader.abortRequest, BlobModule HTTP/WS handlers, RNGestureHandlerModule JS responder, RNLocalize auto-time, and ExpoFontUtils.renderToImageAsync',
    async () => {
      const jsiHost = DETECTED_JSI_HOST;
      if (!jsiHost?.binPath) return;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      if (!tc?.hermescBin) return;

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-partb-modules-'));
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req, srv) {
          const url = new URL(req.url);
          if (url.pathname === '/ws') {
            if (srv.upgrade(req)) return undefined as unknown as Response;
            return new Response('upgrade failed', { status: 400 });
          }
          if (url.pathname === '/bin') {
            return new Response(new Uint8Array([0xde, 0xad, 0xbe, 0xef]), {
              headers: { 'content-type': 'application/octet-stream' },
            });
          }
          if (url.pathname === '/slow.png') {
            const stream = new ReadableStream({
              async start(controller) {
                controller.enqueue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
                await Bun.sleep(4000);
                try {
                  controller.enqueue(new Uint8Array([0x0d, 0x0a, 0x1a, 0x0a]));
                  controller.close();
                } catch {}
              },
            });
            return new Response(stream, { headers: { 'content-type': 'image/png' } });
          }
          return new Response('ok');
        },
        websocket: {
          message(ws, message) {
            if (String(message) === 'sendbin') {
              ws.send(new Uint8Array([1, 2, 3, 4]));
            } else {
              ws.send(String(message));
            }
          },
        },
      });

      const compile = (name: string, src: string): string => {
        const jsPath = path.join(tmpDir, `${name}.js`);
        const hbcPath = path.join(tmpDir, `${name}.hbc`);
        fs.writeFileSync(jsPath, src, 'utf8');
        const c = Bun.spawnSync([tc.hermescBin!, '-emit-binary', '-out', hbcPath, jsPath], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(c.exitCode).toBe(0);
        return hbcPath;
      };

      try {
        const port = server.port;
        const mainOut = path.join(tmpDir, 'main_res.json');
        const mainJs = `
          var results = {};
          var events = [];
          function startTests() {
            var img = globalThis.__turboModuleProxy('ImageLoader');
            var slowUrl = 'http://127.0.0.1:${port}/slow.png';
            var t0 = Date.now();
            img.prefetchImage(slowUrl, 777).then(
              function() { results.abortOutcome = 'resolved'; },
              function(err) {
                results.abortOutcome = 'rejected:' + (err && err.message ? err.message : String(err));
                results.abortElapsedMs = Date.now() - t0;
                img.queryCache([slowUrl]).then(function(cache) { results.abortCache = cache; });
              }
            );
            setTimeout(function() { img.abortRequest(777); }, 60);

            var net = globalThis.__turboModuleProxy('Networking');
            var blob = globalThis.__turboModuleProxy('BlobModule');
            net.sendRequest('GET', 'http://127.0.0.1:${port}/bin', 101, [], {}, 'blob', false, 5000, false);
            setTimeout(function() {
              blob.addNetworkingHandler();
              net.sendRequest('GET', 'http://127.0.0.1:${port}/bin', 102, [], {}, 'blob', false, 5000, false);
            }, 100);

            var ws = globalThis.__turboModuleProxy('WebSocketModule');
            ws.connect('ws://127.0.0.1:${port}/ws', [], {}, 1);

            var loc = globalThis.__turboModuleProxy('RNLocalize');
            results.autoDate = loc.usesAutoDateAndTime();
            results.autoTz = loc.usesAutoTimeZone();

            globalThis.expo.modules.ExpoFontUtils.renderToImageAsync('Hi', {
              fontFamily: 'Helvetica',
              size: 32,
              color: '#FF0000'
            }).then(function(r) { results.fontImg = r; }, function(e) { results.fontImgErr = String(e); });

            var uim = globalThis.nativeFabricUIManager;
            var root = uim.createNode(1, 'RootView', 1, {}, null);
            var cs = uim.createChildSet(1);
            uim.appendChildToSet(cs, root);
            uim.completeRoot(1, cs);

            setTimeout(function() {
              results.net101 = events.filter(function(e) { return e.name === 'didReceiveNetworkData' && e.data[0] === 101; })[0];
              results.net102 = events.filter(function(e) { return e.name === 'didReceiveNetworkData' && e.data[0] === 102; })[0];
              globalThis.expo.modules.ExponentFileSystem.writeAsStringAsync(${JSON.stringify(mainOut)}, JSON.stringify(results));
            }, 1500);
          }
          globalThis.__fbBatchedBridge = {
            callFunctionReturnFlushedQueue: function(mod, fn, args) {
              if (mod === 'AppRegistry' && fn === 'runApplication') { startTests(); return; }
              if (mod === 'RCTDeviceEventEmitter' && fn === 'emit') {
                events.push({ name: args[0], data: args[1] });
                if (args[0] === 'websocketOpen') {
                  globalThis.__turboModuleProxy('WebSocketModule').send('sendbin', 1);
                } else if (args[0] === 'websocketMessage') {
                  var d = args[1];
                  if (!results.wsBefore) {
                    results.wsBefore = d;
                    globalThis.__turboModuleProxy('BlobModule').addWebSocketHandler(1);
                    globalThis.__turboModuleProxy('WebSocketModule').send('sendbin', 1);
                  } else if (!results.wsWithBlob) {
                    results.wsWithBlob = d;
                    globalThis.__turboModuleProxy('BlobModule').removeWebSocketHandler(1);
                    globalThis.__turboModuleProxy('WebSocketModule').send('sendbin', 1);
                  } else if (!results.wsAfterRemove) {
                    results.wsAfterRemove = d;
                    globalThis.__turboModuleProxy('WebSocketModule').close(1000, 'done', 1);
                  }
                }
              }
            },
            getCallableModule: function(name) {
              if (name === 'AppRegistry') return { getAppKeys: function() { return ['TestApp']; }, runApplication: startTests };
              return null;
            }
          };
        `;
        const hbcMain = compile('partb_main', mainJs);
        const mainRes = await runHermesBytecode({
          hbcPath: hbcMain,
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir: path.join(tmpDir, 'st_main'),
          timeoutMs: 15000,
        });
        expect(mainRes.success).toBe(true);
        const parsed = JSON.parse(fs.readFileSync(mainOut, 'utf8')) as Record<string, unknown>;
        expect(String(parsed.abortOutcome)).toContain('aborted');
        expect(Number(parsed.abortElapsedMs)).toBeLessThan(2000);
        expect(Object.keys((parsed.abortCache as Record<string, unknown>) ?? {})).toHaveLength(0);
        const net101 = parsed.net101 as { data: [number, unknown] };
        const net102 = parsed.net102 as { data: [number, { blobId: string; offset: number; size: number }] };
        expect(typeof net101.data[1]).toBe('string');
        expect(net102.data[1].size).toBe(4);
        expect((parsed.wsBefore as { type: string }).type).toBe('binary');
        expect((parsed.wsWithBlob as { type: string; data: { size: number } }).type).toBe('blob');
        expect((parsed.wsWithBlob as { type: string; data: { size: number } }).data.size).toBe(4);
        expect((parsed.wsAfterRemove as { type: string }).type).toBe('binary');
        expect(typeof parsed.autoDate).toBe('boolean');
        expect(typeof parsed.autoTz).toBe('boolean');
        const fontImg = parsed.fontImg as { uri: string; width: number; height: number };
        expect(fontImg.uri.startsWith('file://')).toBe(true);
        expect(fontImg.width).toBeGreaterThan(0);
        expect(fontImg.height).toBeGreaterThan(0);
        const pngBytes = fs.readFileSync(fontImg.uri.replace(/^file:\/\//, ''));
        expect(pngBytes[0]).toBe(0x89);
        expect(pngBytes[1]).toBe(0x50);
        expect(pngBytes[2]).toBe(0x4e);
        expect(pngBytes[3]).toBe(0x47);

        // RNGestureHandlerModule handleSetJSResponder / handleClearJSResponder
        const interactPath = path.join(tmpDir, 'interact.json');
        fs.writeFileSync(interactPath, JSON.stringify([{ type: 'tap', testID: 'gbtn' }]));
        const makeGhJs = (outPath: string, extra: string) => `
          var ghCount = 0;
          var pressCount = 0;
          function runApp() {
            var uim = globalThis.nativeFabricUIManager;
            var rngh = globalThis.__turboModuleProxy('RNGestureHandlerModule');
            var root = uim.createNode(1, 'RootView', 1, {}, null);
            var btn = uim.createNode(10, 'RCTView', 1, { testID: 'gbtn' }, { tag: 10 });
            uim.appendChild(root, btn);
            var cs = uim.createChildSet(1);
            uim.appendChildToSet(cs, root);
            uim.completeRoot(1, cs);
            uim.registerEventHandler(function(eh, evName) {
              if (evName === 'topGestureHandlerStateChange') ghCount++;
              if (evName === 'topPress') {
                pressCount++;
                globalThis.expo.modules.ExponentFileSystem.writeAsStringAsync(${JSON.stringify(outPath)}, JSON.stringify({ ghCount: ghCount, pressCount: pressCount }));
              }
            });
            rngh.createGestureHandler('TapGestureHandler', 42, {});
            rngh.attachGestureHandler(42, 10, 1);
            rngh.flushOperations();
            ${extra}
          }
          globalThis.__fbBatchedBridge = {
            callFunctionReturnFlushedQueue: function(mod, fn) { if (mod === 'AppRegistry' && fn === 'runApplication') runApp(); },
            getCallableModule: function(name) { if (name === 'AppRegistry') return { getAppKeys: function() { return ['TestApp']; }, runApplication: runApp }; return null; }
          };
        `;
        const ghBlockedOut = path.join(tmpDir, 'gh_blocked.json');
        const ghClearedOut = path.join(tmpDir, 'gh_cleared.json');
        const ghBlockedRes = await runHermesBytecode({
          hbcPath: compile('gh_blocked', makeGhJs(ghBlockedOut, 'rngh.handleSetJSResponder(10, true);')),
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          interactScriptPath: interactPath,
          storageDir: path.join(tmpDir, 'st_gh1'),
          timeoutMs: 15000,
        });
        expect(ghBlockedRes.success).toBe(true);
        const ghClearedRes = await runHermesBytecode({
          hbcPath: compile('gh_cleared', makeGhJs(ghClearedOut, 'rngh.handleSetJSResponder(10, true); rngh.handleClearJSResponder();')),
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          interactScriptPath: interactPath,
          storageDir: path.join(tmpDir, 'st_gh2'),
          timeoutMs: 15000,
        });
        expect(ghClearedRes.success).toBe(true);
        expect(JSON.parse(fs.readFileSync(ghBlockedOut, 'utf8'))).toEqual({ ghCount: 0, pressCount: 1 });
        expect(JSON.parse(fs.readFileSync(ghClearedOut, 'utf8'))).toEqual({ ghCount: 3, pressCount: 1 });
      } finally {
        server.stop(true);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );

  test(
    'ImageLoader.prefetchImage joins worker thread cleanly on host exit during slow download and after abort',
    async () => {
      const jsiHost = DETECTED_JSI_HOST;
      if (!jsiHost?.binPath) return;
      const tc = findHermesToolchain(BUILT_HERMES_V98_BIN, jsiHost.hbcVersion);
      if (!tc?.hermescBin) return;

      let slowRequestsStarted = 0;
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-img-shutdown-'));
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname.startsWith('/slow')) {
            slowRequestsStarted++;
            const stream = new ReadableStream({
              async start(controller) {
                controller.enqueue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
                await Bun.sleep(6000);
                try {
                  controller.enqueue(new Uint8Array([0x0d, 0x0a, 0x1a, 0x0a]));
                  controller.close();
                } catch {}
              },
            });
            return new Response(stream, { headers: { 'content-type': 'image/png' } });
          }
          return new Response('ok');
        },
      });

      const compile = (name: string, src: string): string => {
        const jsPath = path.join(tmpDir, `${name}.js`);
        const hbcPath = path.join(tmpDir, `${name}.hbc`);
        fs.writeFileSync(jsPath, src, 'utf8');
        const c = Bun.spawnSync([tc.hermescBin!, '-emit-binary', '-out', hbcPath, jsPath], {
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(c.exitCode).toBe(0);
        return hbcPath;
      };

      try {
        const port = server.port;

        // Case 1: Host exits while a slow ImageLoader.prefetchImage is actively mid-download
        const storage1 = path.join(tmpDir, 'st_slow_exit');
        const slowExitJs = `
          function runApp() {
            var img = globalThis.__turboModuleProxy('ImageLoader');
            img.prefetchImage('http://127.0.0.1:${port}/slow-exit.png', 901);
            setTimeout(function() {}, 100);
            var uim = globalThis.nativeFabricUIManager;
            var root = uim.createNode(1, 'RootView', 1, {}, null);
            var cs = uim.createChildSet(1);
            uim.appendChildToSet(cs, root);
            uim.completeRoot(1, cs);
          }
          globalThis.__fbBatchedBridge = {
            callFunctionReturnFlushedQueue: function(mod, fn) {
              if (mod === 'AppRegistry' && fn === 'runApplication') runApp();
            },
            getCallableModule: function(name) {
              if (name === 'AppRegistry') return { getAppKeys: function() { return ['TestApp']; }, runApplication: runApp };
              return null;
            }
          };
        `;
        const res1 = await runHermesBytecode({
          hbcPath: compile('slow_exit', slowExitJs),
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir: storage1,
          maxTimerTicks: 1,
          timeoutMs: 15000,
        });
        expect(res1.success).toBe(true);
        expect(res1.exitCode).toBe(0);
        expect(slowRequestsStarted).toBeGreaterThanOrEqual(1);
        expect(res1.durationMs).toBeLessThan(4000);
        const cacheDir1 = path.join(storage1, 'image_cache');
        expect(fs.existsSync(cacheDir1) ? fs.readdirSync(cacheDir1) : []).toHaveLength(0);

        // Case 2: Host exits immediately after abortRequest while the slow download is aborting
        const beforeCase2Starts = slowRequestsStarted;
        const storage2 = path.join(tmpDir, 'st_abort_exit');
        const abortExitJs = `
          function runApp() {
            var img = globalThis.__turboModuleProxy('ImageLoader');
            img.prefetchImage('http://127.0.0.1:${port}/slow-abort.png', 902);
            setTimeout(function() { img.abortRequest(902); }, 80);
            var uim = globalThis.nativeFabricUIManager;
            var root = uim.createNode(1, 'RootView', 1, {}, null);
            var cs = uim.createChildSet(1);
            uim.appendChildToSet(cs, root);
            uim.completeRoot(1, cs);
          }
          globalThis.__fbBatchedBridge = {
            callFunctionReturnFlushedQueue: function(mod, fn) {
              if (mod === 'AppRegistry' && fn === 'runApplication') runApp();
            },
            getCallableModule: function(name) {
              if (name === 'AppRegistry') return { getAppKeys: function() { return ['TestApp']; }, runApplication: runApp };
              return null;
            }
          };
        `;
        const res2 = await runHermesBytecode({
          hbcPath: compile('abort_exit', abortExitJs),
          useJsiHost: true,
          jsiHostBin: jsiHost.binPath,
          device: 'pixel-9',
          storageDir: storage2,
          maxTimerTicks: 1,
          timeoutMs: 15000,
        });
        expect(res2.success).toBe(true);
        expect(res2.exitCode).toBe(0);
        expect(slowRequestsStarted).toBeGreaterThan(beforeCase2Starts);
        expect(res2.durationMs).toBeLessThan(4000);
        const cacheDir2 = path.join(storage2, 'image_cache');
        expect(fs.existsSync(cacheDir2) ? fs.readdirSync(cacheDir2) : []).toHaveLength(0);
      } finally {
        server.stop(true);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30000,
  );
});
