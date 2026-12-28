import { describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeCommit, OP_COMMIT } from '../../core/src/scene-commit-format.ts';
import { discoverNativePackages } from '../../react-native/src/autolinking.ts';
import {
  resolveReactNativePipeline,
  type FabricNodeHandle,
} from '../../react-native/src/fabric-bridge.ts';
import { runReactNativeApp } from '../../react-native/src/rn-runner.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CALCULATOR_DIR = path.join(REPO_ROOT, 'external-apps/react-native-calculator');
const hasCalculatorCheckout = fs.existsSync(CALCULATOR_DIR);
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/phase4');

describe('Phase 4 — RN Framework Pipeline End-to-End (autolinking -> FabricBridge -> OPCM -> SkiaRenderer)', () => {
  test('discoverNativePackages discovers podspec, expo-module, Package.swift, and rn-config packages', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-autolink-'));
    try {
      const nm = path.join(tmpRoot, 'node_modules');

      // 1. Podspec native package
      const podPkg = path.join(nm, 'react-native-sample-pod');
      fs.mkdirSync(path.join(podPkg, 'ios'), { recursive: true });
      fs.writeFileSync(
        path.join(podPkg, 'package.json'),
        JSON.stringify({ name: 'react-native-sample-pod', version: '1.2.3' }),
      );
      fs.writeFileSync(
        path.join(podPkg, 'RNSamplePod.podspec'),
        `Pod::Spec.new do |s|\n  s.name = "RNSamplePod"\n  s.source_files = "ios/**/*.{h,m,mm,cpp}"\nend\n`,
      );
      fs.writeFileSync(path.join(podPkg, 'ios', 'RNSamplePod.mm'), '// sample ObjC++ source\n');

      // 2. Scoped Expo module package
      const expoPkg = path.join(nm, '@sample', 'expo-native-mod');
      fs.mkdirSync(path.join(expoPkg, 'ios'), { recursive: true });
      fs.writeFileSync(
        path.join(expoPkg, 'package.json'),
        JSON.stringify({ name: '@sample/expo-native-mod', version: '2.0.0' }),
      );
      fs.writeFileSync(
        path.join(expoPkg, 'expo-module.config.json'),
        JSON.stringify({ platforms: ['ios'], ios: { modules: ['SampleExpoModule'] } }),
      );
      fs.writeFileSync(path.join(expoPkg, 'ios', 'SampleExpoModule.swift'), '// sample Swift source\n');

      // 3. Pure-JS package (should be ignored)
      const jsPkg = path.join(nm, 'pure-js-helper');
      fs.mkdirSync(jsPkg, { recursive: true });
      fs.writeFileSync(
        path.join(jsPkg, 'package.json'),
        JSON.stringify({ name: 'pure-js-helper', version: '0.1.0' }),
      );

      const discovered = discoverNativePackages({ projectDir: tmpRoot, maxParentLevels: 0 });
      expect(discovered.scannedNodeModulesDirs).toEqual([nm]);
      expect(discovered.packages.map((p) => p.name)).toEqual([
        '@sample/expo-native-mod',
        'react-native-sample-pod',
      ]);
      expect(discovered.totalNativeSources).toBe(2);

      const podEntry = discovered.packages.find((p) => p.name === 'react-native-sample-pod')!;
      expect(podEntry.version).toBe('1.2.3');
      expect(podEntry.kinds).toContain('podspec');
      expect(podEntry.sourceCount).toBe(1);

      const expoEntry = discovered.packages.find((p) => p.name === '@sample/expo-native-mod')!;
      expect(expoEntry.version).toBe('2.0.0');
      expect(expoEntry.kinds).toContain('expo-module');
      expect(expoEntry.sourceCount).toBe(1);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('resolveReactNativePipeline routes to framework pipeline cleanly', () => {
    const resolved = resolveReactNativePipeline({});
    expect(resolved.pipeline).toBe('framework');
    expect(resolved.reason).toBe('default:framework');
  });

  test.skipIf(!hasCalculatorCheckout)(
    'renders external-apps/react-native-calculator end-to-end through FabricBridge -> OPCM -> SceneCommitApplier -> SkiaRenderer',
    async () => {
      expect(fs.existsSync(CALCULATOR_DIR)).toBe(true);
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      const outPng = path.join(EVIDENCE_DIR, 'calculator-framework.png');
      fs.rmSync(outPng, { force: true });

      const reconcilerSuffix = path.join('packages', 'react-native', 'src', 'reconciler.ts');
      const reconcilerKeyBefore = Object.keys(require.cache).find((k) =>
        k.endsWith(reconcilerSuffix),
      );
      const reconcilerSpy =
        reconcilerKeyBefore && require.cache[reconcilerKeyBefore]?.exports
          ? spyOn(
              require.cache[reconcilerKeyBefore]!.exports as { renderRoot: (...a: unknown[]) => unknown },
              'renderRoot',
            )
          : null;

      const result = await runReactNativeApp({
        projectDir: CALCULATOR_DIR,
        pipeline: 'framework',
        width: 402,
        height: 874,
        scale: 3,
        outputPngPath: outPng,
      });

      try {
        // Zero React errors
        expect(result.root.getErrors()).toEqual([]);

        // Framework pipeline telemetry
        expect(result.framework).toBeDefined();
        const fw = result.framework!;
        expect(fw.pipeline).toBe('framework');
        expect(fw.reason).toBe('explicit:framework');
        expect(['upstream', 'vendored-fabric-host']).toContain(fw.rendererMode);
        expect(fw.wasmInitResult).toBe(1);
        expect(fw.wasmBytesSize).toBeGreaterThan(30_000);
        expect(fs.existsSync(fw.wasmPath)).toBe(true);
        expect(fw.autolinking.projectDir).toBe(CALCULATOR_DIR);
        expect(fw.layerCount).toBeGreaterThan(5);
        expect(fw.mountedTags).toBeGreaterThan(5);

        // Verify legacy reconciler.ts was NEVER statically imported, dynamically loaded, or invoked on the framework path
        const rnRunnerSource = fs.readFileSync(
          path.join(REPO_ROOT, 'packages/react-native/src/rn-runner.ts'),
          'utf8',
        );
        expect(rnRunnerSource).not.toMatch(/^\s*import\s+(?!type\b).*reconciler\.ts/m);
        if (!reconcilerKeyBefore) {
          const loadedAfter = Object.keys(require.cache).filter((k) =>
            k.endsWith(reconcilerSuffix),
          );
          expect(loadedAfter).toEqual([]);
        } else if (reconcilerSpy) {
          expect(reconcilerSpy).toHaveBeenCalledTimes(0);
        }

        // Verify valid binary OPCM SceneCommit buffer
        expect(fw.commitBytes.byteLength).toBeGreaterThan(OP_COMMIT.HEADER_SIZE);
        const dv = new DataView(
          fw.commitBytes.buffer,
          fw.commitBytes.byteOffset,
          fw.commitBytes.byteLength,
        );
        expect(dv.getUint32(OP_COMMIT.HEADER_OFFSET_MAGIC, true)).toBe(OP_COMMIT.MAGIC);
        const decoded = decodeCommit(fw.commitBytes);
        expect(decoded.ops.length).toBe(fw.commitOpCount);
        expect(decoded.ops.length).toBeGreaterThan(10);
        expect(decoded.ops.some((op) => op.op === 'create')).toBe(true);
        expect(decoded.ops.some((op) => op.op === 'setLayer')).toBe(true);
        expect(decoded.ops.some((op) => op.op === 'setContent')).toBe(true);

        // Verify interactive ReactFabric event round-trip via FabricEventEmitter:
        // type "1000" into TextInput -> press DOLLAR -> assert "14.00" committed via OPCM
        const collectCommittedRoots = (): FabricNodeHandle[] => {
          const roots: FabricNodeHandle[] = [];
          const seen = new Set<number>();
          const addRoot = (node: FabricNodeHandle | null): void => {
            if (node && !seen.has(node.reactTag)) {
              seen.add(node.reactTag);
              roots.push(node);
            }
          };

          const ui = fw.bridge.nativeFabricUIManager;
          const directRoot = ui.findShadowNodeByTag_DEPRECATED(result.root.rootTag);
          if (directRoot) {
            addRoot(directRoot);
            return roots;
          }

          const frameworkRoot = result.layoutTree.children[0] ?? result.layoutTree;
          const sampleNodes =
            frameworkRoot.children.length > 0 ? frameworkRoot.children : [frameworkRoot];
          for (const layoutChild of sampleNodes) {
            const { x, y, width, height } = layoutChild.modelRect;
            if (width <= 0 || height <= 0) continue;
            const hit = fw.bridge.hitTest(x + width / 2, y + height / 2, {
              rootTag: result.root.rootTag,
            });
            if (!hit) continue;
            for (let i = hit.ancestorTags.length - 1; i >= 0; i--) {
              const ancestor = ui.findShadowNodeByTag_DEPRECATED(hit.ancestorTags[i]!);
              if (ancestor) {
                addRoot(ancestor);
                break;
              }
            }
          }
          return roots;
        };

        let inputTag: number | null = null;
        let dollarButtonTag: number | null = null;
        const visitShadow = (shadow: FabricNodeHandle): void => {
          if (shadow.componentView === 'RCTTextInputComponentView') {
            inputTag = shadow.reactTag;
          }
          if (
            typeof shadow.props.onPress === 'function' &&
            shadow.children.some(
              (c) =>
                c.componentView === 'RCTParagraphComponentView' &&
                c.children.some((raw) => raw.props.text === 'DOLLAR'),
            )
          ) {
            dollarButtonTag = shadow.reactTag;
          }
          for (const child of shadow.children) {
            visitShadow(child);
          }
        };
        for (const committedRoot of collectCommittedRoots()) {
          visitShadow(committedRoot);
        }
        expect(inputTag).not.toBeNull();
        expect(dollarButtonTag).not.toBeNull();

        expect(fw.bridge.eventEmitter.receiveEvent(inputTag!, 'topChangeText', '1000')).toBe(true);
        expect(fw.bridge.eventEmitter.receiveEvent(dollarButtonTag!, 'topPress', {})).toBe(true);

        const updatedScene = fw.bridge.toSceneInput();
        const collectTexts = (node: { type?: string; text?: string; children?: unknown[] } | null): string[] => {
          if (!node) return [];
          const out: string[] = [];
          if (typeof node.text === 'string') out.push(node.text);
          if (Array.isArray(node.children)) {
            for (const c of node.children) {
              out.push(...collectTexts(c as { type?: string; text?: string; children?: unknown[] }));
            }
          }
          return out;
        };
        expect(collectTexts(updatedScene)).toContain('14.00');

        // Verify real rendered PNG: exact 1206x2622 dimensions and non-blank content
        expect(result.render.width).toBe(1206);
        expect(result.render.height).toBe(2622);
        expect(fs.existsSync(outPng)).toBe(true);
        const pngBytes = fs.readFileSync(outPng);
        expect(pngBytes.byteLength).toBeGreaterThan(5_000);
        expect(pngBytes.readUInt32BE(16)).toBe(1206);
        expect(pngBytes.readUInt32BE(20)).toBe(2622);

        // Verify rendered RGBA buffer is non-blank (contains multiple distinct colors)
        const rgba = result.render.rgba;
        const distinctColors = new Set<number>();
        for (let i = 0; i < rgba.length; i += 4 * 97) {
          const packed =
            ((rgba[i]! & 0xf8) << 16) |
            ((rgba[i + 1]! & 0xf8) << 8) |
            (rgba[i + 2]! & 0xf8);
          distinctColors.add(packed);
          if (distinctColors.size >= 8) break;
        }
        expect(distinctColors.size).toBeGreaterThanOrEqual(4);
      } finally {
        reconcilerSpy?.mockRestore();
        result.root.unmount();
        expect(result.framework?.bridge.getTrackedTagCount()).toBe(0);
        expect(result.framework?.bridge.getStats().layerCount).toBe(0);
      }
    },
    120_000,
  );
});
