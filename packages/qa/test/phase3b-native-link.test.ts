import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPhase3bFabricWasmModule,
  findUpstreamReactNativeDir,
  type BuildPhase3bFabricWasmResult,
} from '../../core/src/native-package-builder.ts';
import {
  decodeCommit,
  OP_COMMIT,
  OP_FIELD,
  OP_KIND,
  OP_VT,
} from '../../core/src/scene-commit-format.ts';
import { createFabricBridge } from '../../react-native/src/fabric-bridge.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const PHASE3B_BUILD_DIR = path.join(REPO_ROOT, '.omo/build-cache/phase3b');

describe('Phase 3b — Real Upstream C++/ObjC++ -> wasm32 Compilation, Link & Fabric JSI/SceneCommit Proof', () => {
  let built: BuildPhase3bFabricWasmResult;

  test('compiles real upstream ReactCommon Yoga + ObjCRuntime + JSIHost + ObjC++ (.mm) and links runnable wasm32 reactor', () => {
    const rnDir = findUpstreamReactNativeDir(REPO_ROOT);
    expect(rnDir).not.toBeNull();

    built = buildPhase3bFabricWasmModule({
      workspaceRoot: REPO_ROOT,
      buildDir: PHASE3B_BUILD_DIR,
    });

    // Verify all real compiled artifacts exist and are non-empty
    expect(fs.existsSync(built.objcRuntimeObject.objectPath)).toBe(true);
    expect(built.objcRuntimeObject.bytesSize).toBeGreaterThan(1000);

    expect(fs.existsSync(built.jsiHostObject.objectPath)).toBe(true);
    expect(built.jsiHostObject.bytesSize).toBeGreaterThan(5000);

    // Real upstream Yoga: 16 C++20 translation units compiled & archived into libyoga.a
    expect(built.yogaPackage.objectFiles.length).toBeGreaterThanOrEqual(14);
    expect(built.yogaPackage.archivePath).not.toBeNull();
    expect(fs.existsSync(built.yogaPackage.archivePath!)).toBe(true);
    expect(built.yogaPackage.totalObjectBytes).toBeGreaterThan(20_000);

    // Real Objective-C++ (.mm) compiled with gnustep-1.9 + -fno-exceptions + -fno-objc-exceptions
    expect(fs.existsSync(built.objcxxViewObject.objectPath)).toBe(true);
    expect(built.objcxxViewObject.bytesSize).toBeGreaterThan(200);
    expect(built.objcxxViewObject.command).toContain('-fobjc-runtime=gnustep-1.9');
    expect(built.objcxxViewObject.command).toContain('-fno-exceptions');
    expect(built.objcxxViewObject.command).toContain('-fno-objc-exceptions');

    // Linked wasm32 reactor module passes WebAssembly validation
    expect(fs.existsSync(built.wasmPath)).toBe(true);
    expect(built.wasmBytes.byteLength).toBeGreaterThan(30_000);
    expect(WebAssembly.validate(built.wasmBytes)).toBe(true);
  }, 60_000);

  test('instantiates linked wasm32 module in FabricBridge and executes real JS <-> C++ JSI <-> binary SceneCommit round-trip', async () => {
    expect(built).toBeDefined();
    const bridge = createFabricBridge({ viewport: { width: 393, height: 852, scale: 3 } });
    const loaded = await bridge.loadWasmModule(built.wasmBytes);

    // 1. C++ WasmJSIRuntime initialized and installed nativeFabricUIManager & __turboModuleProxy onto globalObject
    expect(loaded.initResult).toBe(1);
    expect(typeof loaded.exports.op_jsi_fabric_node_count).toBe('function');
    expect(typeof loaded.exports.openpeach_scene_commit).toBe('function');

    const wasmUi = bridge.globalObject.nativeFabricUIManager as {
      createNode: (
        tag: number,
        viewName: string,
        rootTag: number,
        props: Record<string, unknown>,
        eventTarget: unknown,
      ) => Record<string, unknown>;
      completeRoot: (rootTag: number, childSet: unknown) => void;
    };
    expect(typeof wasmUi.createNode).toBe('function');
    expect(typeof wasmUi.completeRoot).toBe('function');

    // 2. Host JS -> Wasm C++ JSI HostFunction -> C++ FabricShadowNode -> HostObject Proxy readback
    const nodeA = wasmUi.createNode(101, 'RCTView', 1, { width: 361, height: 120, opacity: 0.9 }, null);
    const nodeB = wasmUi.createNode(102, 'RCTParagraph', 1, { width: 361, height: 200, opacity: 1.0 }, null);

    expect(nodeA.tag).toBe(101);
    expect(nodeA.viewName).toBe('RCTView');
    expect(nodeA.surfaceId).toBe(1);
    expect(nodeA.width).toBe(361);
    expect(nodeA.height).toBe(120);
    expect(nodeA.opacity).toBeCloseTo(0.9, 5);

    expect(nodeB.tag).toBe(102);
    expect(nodeB.viewName).toBe('RCTParagraph');
    expect(loaded.exports.op_jsi_fabric_node_count()).toBe(2);

    wasmUi.completeRoot(1, [nodeA, nodeB]);
    expect(loaded.exports.op_jsi_fabric_root_commits()).toBe(1);

    // Verify no runaway JSI handle leaks across repeated JS <-> C++ calls
    const beforeHandles = bridge.getStats().handleStats.liveSlots;
    for (let i = 0; i < 50; i++) {
      const n = wasmUi.createNode(200 + i, 'RCTView', 1, { width: 100, height: 40, opacity: 1 }, null);
      expect(n.tag).toBe(200 + i);
    }
    const afterHandles = bridge.getStats().handleStats.liveSlots;
    expect(afterHandles - beforeHandles).toBeLessThanOrEqual(5);

    // 3. Real upstream C++ Yoga flexbox layout + ObjC++ view tag + binary OP_COMMIT buffer from wasm32
    const commitBytes = loaded.commitFromWasm(393, 852, 120, 200, 16, 1);
    expect(commitBytes.byteLength).toBeGreaterThan(OP_COMMIT.HEADER_SIZE);

    const view = new DataView(commitBytes.buffer, commitBytes.byteOffset, commitBytes.byteLength);
    expect(view.getUint32(OP_COMMIT.HEADER_OFFSET_MAGIC, true)).toBe(OP_COMMIT.MAGIC);

    // Decode with reference SceneCommit decoder and assert exact Yoga-computed geometry
    const decoded = decodeCommit(commitBytes);
    expect(decoded.sequence).toBe(1);
    expect(decoded.ops.length).toBe(8);

    const creates = decoded.ops.filter((op) => op.op === 'create');
    expect(creates).toEqual([
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      { op: 'create', id: 2, kind: OP_KIND.LAYER },
      { op: 'create', id: 3, kind: OP_KIND.LAYER },
    ]);

    const setLayers = decoded.ops.filter((op) => op.op === 'setLayer');
    const child1Layer = setLayers.find((op) => op.id === 2)!;
    const child2Layer = setLayers.find((op) => op.id === 3)!;

    const child1Bounds = child1Layer.fields.find((f) => f.field === OP_FIELD.BOUNDS.id)!.value;
    const child1Pos = child1Layer.fields.find((f) => f.field === OP_FIELD.POSITION.id)!.value;
    const child2Bounds = child2Layer.fields.find((f) => f.field === OP_FIELD.BOUNDS.id)!.value;
    const child2Pos = child2Layer.fields.find((f) => f.field === OP_FIELD.POSITION.id)!.value;

    // Yoga column layout: root 393x852 with 16pt padding -> inner width = 361
    // child1: left=16, top=16, w=361, h=120 -> center=(196.5, 76)
    // child2: left=16, top=136, w=361, h=200 -> center=(196.5, 236)
    expect(child1Bounds).toEqual({ type: OP_VT.RECT, value: [0, 0, 361, 120] });
    expect(child1Pos).toEqual({ type: OP_VT.VEC2, value: [196.5, 76] });
    expect(child2Bounds).toEqual({ type: OP_VT.RECT, value: [0, 0, 361, 200] });
    expect(child2Pos).toEqual({ type: OP_VT.VEC2, value: [196.5, 236] });

    // 4. SceneCommitApplier inside FabricBridge ingested the wasm binary commit into Scene IR
    expect(bridge.applier.sequence).toBe(1);
    expect(bridge.applier.layerCount).toBe(3);
    const scene = bridge.toSceneInput();
    expect(scene).not.toBeNull();
    expect(scene!.children?.length).toBe(2);
  });
});
