import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HBC_MAGIC_BYTES,
  compileJsToHbc,
  findHermesToolchain,
  inspectHbcCompatibility,
  inspectHbcSections,
  readHbcHeader,
  runHermesBytecode,
} from '../hermes-vm.ts';

const EVIDENCE_DIR = '/Users/indo/code/project/openpeach/.omo/evidence/hermes-vm';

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
});
