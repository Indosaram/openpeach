import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../../core/src/index.ts';
import {
  HBC_MAGIC_BYTES,
  compileJsToHbc,
  findHermesJsiHost,
  findHermesToolchain,
  inspectHbcCompatibility,
  inspectHbcSections,
  readHbcHeader,
  runHermesBytecode,
} from '../hermes-vm.ts';

const EVIDENCE_DIR = path.resolve(process.cwd(), '.omo/evidence/hermes-vm');
const BUILT_JSI_HOST_BIN = path.resolve(process.cwd(), '.omo/work/jsi-host-build/openpeach-hermes-jsi-host');
const BUILT_HERMES_V98_BIN = path.resolve(process.cwd(), '.omo/work/hermes-v98-build/bin/hermes');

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

  test('executes small matching-version .hbc via native C++ JSI host and records Fabric calls', async () => {
    const jsiHost = findHermesJsiHost(undefined, BUILT_JSI_HOST_BIN);
    if (!jsiHost) {
      console.warn(
        '[hermes-vm.test] Native JSI host binary (openpeach-hermes-jsi-host) is not built; ' +
          'run packages/qa/native/hermes-jsi-host/build.sh to build it.',
      );
      expect(jsiHost).toBeNull();
      return;
    }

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

  test('honestly fails level2 when a fatal exception is reported during global evaluation', async () => {
    const jsiHost = findHermesJsiHost(undefined, BUILT_JSI_HOST_BIN);
    if (!jsiHost) return;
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

  test('never counts LogBox or pre-runApplication UI calls toward app levels 3-5', async () => {
    const jsiHost = findHermesJsiHost(undefined, BUILT_JSI_HOST_BIN);
    if (!jsiHost) return;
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

  test('passes all resolveDevicePreset metrics (size, scale, physical size, insets) to native JSI host', async () => {
    const jsiHost = findHermesJsiHost(undefined, BUILT_JSI_HOST_BIN);
    if (!jsiHost) return;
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

  test('requires every level (including level5 UI calls) for useJsiHost success and reports noopCalls', async () => {
    const jsiHost = findHermesJsiHost(undefined, BUILT_JSI_HOST_BIN);
    if (!jsiHost) return;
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

  test('executes unmodified commercial Rocket.Chat 4.79.0 HBC v98 bundle via native JSI host when present', async () => {
    const bundlePath = path.resolve(process.cwd(), '.omo/work/rocketchat-4.79.0/index.android.bundle');
    const jsiHost = findHermesJsiHost(98, BUILT_JSI_HOST_BIN);

    if (!fs.existsSync(bundlePath) || !jsiHost) {
      console.warn(
        '[hermes-vm.test] Skipping commercial bundle execution check because ' +
          (!jsiHost
            ? 'native HBC v98 JSI host is absent'
            : `bundle ${bundlePath} is not downloaded`),
      );
      return;
    }

    const header = readHbcHeader(bundlePath);
    expect(header.validMagic).toBe(true);
    expect(header.hbcVersion).toBe(98);

    const res = await runHermesBytecode({
      hbcPath: bundlePath,
      useJsiHost: true,
      jsiHostBin: jsiHost.binPath,
      platform: 'android',
      device: 'pixel-9',
      timeoutMs: 30000,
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
    expect(res.jsiReport?.usedNoops).toBe(false);
    expect(res.jsiReport?.noopCalls).toEqual([]);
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
  }, 30000);
});
