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
  readHbcHeader,
  resolveAndroidDrawableFromApk,
  runHermesBytecode,
} from '../hermes-vm.ts';

const EVIDENCE_DIR = path.resolve(process.cwd(), '.omo/evidence/hermes-vm');
const BUILT_JSI_HOST_BIN = path.resolve(process.cwd(), '.omo/work/jsi-host-build/openpeach-hermes-jsi-host');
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
    var autoTzUnavailable = false;
    try { loc.usesAutoTimeZone(); } catch (e) { autoTzUnavailable = String(e).indexOf('unavailable') !== -1; }
    var numFmt = loc.getNumberFormatSettings();
    var payload = {
      serial: pc.Serial === undefined ? 'MISSING' : pc.Serial,
      fingerprint: pc.Fingerprint === undefined ? 'MISSING' : pc.Fingerprint,
      serverHost: pc.ServerHost === undefined ? 'MISSING' : pc.ServerHost,
      deviceId: dic.deviceId === undefined ? 'MISSING' : dic.deviceId,
      buildIdUnavailable: buildIdUnavailable,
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
        expect(props?.autoTzUnavailable).toBe(true);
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
});
