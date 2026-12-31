import { describe, expect, test } from 'bun:test';
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  build3DSceneLayerNode,
  isNative3DRendererAvailable,
  render3DSceneDescriptorToRgba,
  render3DSceneSoftware,
  type Scene3DRenderDescriptor,
} from '../src/scene3d-bridge.ts';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const COMPOSITOR_LIB = join(REPO_ROOT, 'native/compositor/build/libopenpeach_compositor.dylib');

function makeCheckerTexture(size = 8): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const bright = ((x >> 1) + (y >> 1)) % 2 === 0;
      const idx = (y * size + x) * 4;
      rgba[idx + 0] = bright ? 245 : 30;
      rgba[idx + 1] = bright ? 220 : 40;
      rgba[idx + 2] = bright ? 60 : 210;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('Phase 5: Real 3D Mesh Renderer (C++ + TS Software Fallback) & Multi-Scroll / UTF-8 / OPCM Frame Loop', () => {
  test('renders indexed textured quad meshes with perspective-correct UV sampling in both native C++ and TS software fallback', () => {
    const texRgba = makeCheckerTexture(8);
    const desc: Scene3DRenderDescriptor = {
      framework: 'Metal',
      width: 96,
      height: 96,
      camera: {
        position: [0, 0, 3.0],
        target: [0, 0, 0],
        up: [0, 1, 0],
        fovY: 50,
        near: 0.1,
        far: 50,
      },
      lights: [
        { type: 'directional', direction: [0.2, 0.5, 1.0], color: [1, 1, 1], intensity: 1.0 },
        { type: 'point', position: [0.8, 0.8, 1.8], color: [1.0, 0.9, 0.8], intensity: 1.2, range: 6.0 },
      ],
      nodes: [
        {
          name: 'TexturedQuad',
          kind: 'mesh',
          position: [0, 0, 0],
          mesh: {
            positions: [
              -1.1, -1.1, 0,
               1.1, -1.1, 0,
               1.1,  1.1, 0,
              -1.1,  1.1, 0,
            ],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
            uvs: [0, 1, 1, 1, 1, 0, 0, 0],
            indices: [0, 1, 2, 0, 2, 3],
          },
          material: {
            baseColor: [1, 1, 1, 1],
            metallic: 0.1,
            roughness: 0.4,
            texture: { width: 8, height: 8, rgba: texRgba },
          },
        },
      ],
    };

    const nativeRes = render3DSceneDescriptorToRgba(desc);
    const swRes = render3DSceneSoftware(desc);

    expect(nativeRes.shadedPixels).toBeGreaterThan(2500);
    expect(swRes.shadedPixels).toBeGreaterThan(2500);
    if (isNative3DRendererAvailable()) {
      expect(nativeRes.backend).toBe('native');
    }
    expect(swRes.backend).toBe('software');

    // Verify checker texture produced both warm yellow-bright pixels and blue-dark pixels
    const verifyCheckerColors = (rgba: Uint8Array) => {
      let yellowCount = 0;
      let blueCount = 0;
      for (let i = 0; i < rgba.byteLength; i += 4) {
        const r = rgba[i]!;
        const g = rgba[i + 1]!;
        const b = rgba[i + 2]!;
        if (r > 130 && g > 110 && r > b + 40) yellowCount += 1;
        if (b > 90 && b > r + 40) blueCount += 1;
      }
      expect(yellowCount).toBeGreaterThan(300);
      expect(blueCount).toBeGreaterThan(300);
    };
    verifyCheckerColors(nativeRes.rgba);
    verifyCheckerColors(swRes.rgba);
  });

  test('renders procedural sphere, plane, cylinder, OBJ text mesh, and embedded glTF 2.0 geometry', () => {
    const objPyramid = `
      # Simple OBJ pyramid with quad base and 4 triangular sides
      v -0.6 -0.5 0.6
      v  0.6 -0.5 0.6
      v  0.6 -0.5 -0.6
      v -0.6 -0.5 -0.6
      v  0.0  0.7 0.0
      f 1 2 5
      f 2 3 5
      f 3 4 5
      f 4 1 5
      f 4 3 2 1
    `;

    // Build real glTF 2.0 JSON with embedded base64 data URI triangle buffer
    const triPositions = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.6, 0]);
    const triIndices = new Uint16Array([0, 1, 2]);
    const gltfBin = new Uint8Array(triPositions.byteLength + triIndices.byteLength);
    gltfBin.set(new Uint8Array(triPositions.buffer), 0);
    gltfBin.set(new Uint8Array(triIndices.buffer), triPositions.byteLength);
    const gltfDoc = {
      asset: { version: '2.0' },
      buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(gltfBin).toString('base64')}`, byteLength: gltfBin.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: triPositions.byteLength },
        { buffer: 0, byteOffset: triPositions.byteLength, byteLength: triIndices.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    };

    const desc: Scene3DRenderDescriptor = {
      framework: 'RealityKit',
      width: 128,
      height: 96,
      camera: { eye: [0, 1.4, 5.2], target: [0, 0, 0], fovDeg: 55 },
      materials: {
        gold: { baseColor: [0.95, 0.78, 0.28, 1.0], metallic: 0.9, roughness: 0.2 },
      },
      meshes: {
        pyramid: { obj: objPyramid },
      },
      entities: [
        { name: 'Floor', kind: 'plane', position: [0, -0.9, 0], width: 6, depth: 6, material: { r: 0.25, g: 0.28, b: 0.34, metallic: 0.1, roughness: 0.8 } },
        { name: 'Sphere', kind: 'sphere', position: [-1.4, 0.0, 0], radius: 0.65, segments: 18, rings: 12, materialRef: 'gold' },
        { name: 'Cylinder', kind: 'cylinder', position: [0.0, 0.0, -0.3], radius: 0.45, height: 1.1, segments: 16, material: { r: 0.2, g: 0.75, b: 0.9, metallic: 0.3, roughness: 0.3 } },
        { name: 'ObjPyramid', kind: 'obj', position: [1.3, 0.0, 0.2], meshRef: 'pyramid', rotationYRad: 0.4, material: { r: 0.9, g: 0.35, b: 0.25, metallic: 0.2, roughness: 0.35 } },
        { name: 'GltfTri', kind: 'gltf', position: [0.0, 0.9, 0.5], gltf: { json: gltfDoc }, material: { r: 0.35, g: 0.95, b: 0.45, metallic: 0.1, roughness: 0.4 } },
      ],
    };

    const nativeRes = render3DSceneDescriptorToRgba(desc);
    const swRes = render3DSceneSoftware(desc);
    expect(nativeRes.shadedPixels).toBeGreaterThan(2000);
    expect(swRes.shadedPixels).toBeGreaterThan(2000);

    const layer = build3DSceneLayerNode(desc, { testID: 'rk-full-scene' });
    expect(layer.type).toBe('Image');
    expect((layer.props?.scene3d as { nodeCount: number }).nodeCount).toBe(5);
  });

  test('supports orthographic camera projection and back-to-front alpha-sorted translucent blending', () => {
    const desc: Scene3DRenderDescriptor = {
      framework: 'SceneKit',
      width: 64,
      height: 64,
      camera: {
        eye: [0, 0, 5],
        target: [0, 0, 0],
        projection: 'orthographic',
        orthoScale: 1.5,
      },
      lights: [{ type: 'directional', direction: [0, 0, 1], color: [1, 1, 1], intensity: 1.0 }],
      nodes: [
        // Opaque red backdrop cube at z = -0.5
        {
          name: 'OpaqueRed',
          kind: 'box',
          position: [0, 0, -0.5],
          size: 2.0,
          material: { r: 1.0, g: 0.05, b: 0.05, a: 1.0, metallic: 0.0, roughness: 0.9 },
        },
        // Translucent green quad directly in front at z = +1.0 (50% opacity)
        {
          name: 'TranslucentGreen',
          kind: 'mesh',
          position: [0, 0, 1.0],
          mesh: {
            positions: [-0.8, -0.8, 0, 0.8, -0.8, 0, 0.8, 0.8, 0, -0.8, 0.8, 0],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2, 0, 2, 3],
          },
          material: { r: 0.05, g: 1.0, b: 0.05, opacity: 0.5, metallic: 0.0, roughness: 0.9 },
        },
      ],
    };

    const res = render3DSceneDescriptorToRgba(desc);
    const swRes = render3DSceneSoftware(desc);

    // Center pixel (32, 32) must show BOTH red (from behind) AND green (blended in front)!
    for (const r of [res, swRes]) {
      const idx = (32 * 64 + 32) * 4;
      expect(r.rgba[idx + 0]!).toBeGreaterThan(60); // red leaked through 50% translucent green
      expect(r.rgba[idx + 1]!).toBeGreaterThan(60); // green blended on top
      expect(r.rgba[idx + 2]!).toBeLessThan(60);    // low blue
      expect(r.rgba[idx + 3]!).toBe(255);
    }
  });

  test('Phase 5 C++ op_frame_loop supports independent multi-scroll views, full UTF-8/IME input, and direct compositor layer sync', () => {
    if (!existsSync(COMPOSITOR_LIB)) return;

    const lib = dlopen(COMPOSITOR_LIB, {
      op_comp_create: { args: [FFIType.u32, FFIType.u32, FFIType.f32, FFIType.u32, FFIType.ptr], returns: FFIType.ptr },
      op_comp_destroy: { args: [FFIType.ptr], returns: FFIType.void },
      op_comp_commit_and_render: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.f64, FFIType.u32], returns: FFIType.i32 },
      op_comp_get_presentation_layer: { args: [FFIType.ptr, FFIType.u32, FFIType.f64, FFIType.ptr], returns: FFIType.i32 },
      op_frame_loop_create: { args: [FFIType.ptr, FFIType.f32, FFIType.f32], returns: FFIType.ptr },
      op_frame_loop_destroy: { args: [FFIType.ptr], returns: FFIType.void },
      op_frame_loop_set_layout_nodes: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      op_frame_loop_set_layer_scroll_bounds: { args: [FFIType.ptr, FFIType.u32, FFIType.f64, FFIType.f64], returns: FFIType.i32 },
      op_frame_loop_get_layer_scroll_offset: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      op_frame_loop_push_touch: { args: [FFIType.ptr, FFIType.u32, FFIType.f32, FFIType.f32, FFIType.f64], returns: FFIType.i32 },
      op_frame_loop_push_key: { args: [FFIType.ptr, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
      op_frame_loop_push_utf8: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
      op_frame_loop_set_ime_marked_text: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u32], returns: FFIType.i32 },
      op_frame_loop_get_ime_marked_text: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
      op_frame_loop_commit_ime_text: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
      op_frame_loop_step: { args: [FFIType.ptr, FFIType.u64, FFIType.f64, FFIType.ptr], returns: FFIType.i32 },
      op_frame_loop_get_text: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    });

    const status = new Int32Array(1);
    const comp = lib.symbols.op_comp_create(400, 600, 1.0, 4, ptr(status));
    expect(comp).not.toBeNull();

    // Create root (1) + two side-by-side scroll view layers (10 and 20) inside op_compositor via OPCM v2.1
    const opcmParts: number[] = [];
    const pushU16 = (v: number) => opcmParts.push(v & 0xff, (v >> 8) & 0xff);
    const pushU32 = (v: number) => opcmParts.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
    for (let i = 0; i < 24; i++) opcmParts.push(0); // header placeholder
    const addCreate = (id: number, kind: number) => {
      pushU16(1); pushU16(0); pushU32(16);
      pushU32(id); pushU32(kind);
    };
    addCreate(1, 5); // ROOT
    addCreate(10, 1); // Left ScrollView
    addCreate(20, 1); // Right ScrollView
    const opcmBytes = new Uint8Array(opcmParts);
    const dv = new DataView(opcmBytes.buffer);
    dv.setUint32(0, 0x4d43504f, true);
    dv.setUint16(4, 2, true);
    dv.setUint16(6, 1, true);
    dv.setUint32(8, 24, true);
    dv.setUint32(12, opcmBytes.byteLength, true);
    dv.setUint32(16, 3, true);
    dv.setUint32(20, 1, true);
    expect(lib.symbols.op_comp_commit_and_render(comp, ptr(opcmBytes), BigInt(opcmBytes.byteLength), 0.0, 0)).toBe(0);

    const loop = lib.symbols.op_frame_loop_create(comp, 400, 600);
    expect(loop).not.toBeNull();

    // Layout: Row root (1) -> Left scroll (10, x=0..200) and Right scroll (20, x=200..400)
    const nodesBuf = new ArrayBuffer(3 * 40);
    const ndv = new DataView(nodesBuf);
    const writeNode = (idx: number, id: number, pid: number, flags: number, w: number, h: number) => {
      const o = idx * 40;
      ndv.setUint32(o + 0, id, true);
      ndv.setUint32(o + 4, pid, true);
      ndv.setUint32(o + 8, flags, true);
      ndv.setFloat32(o + 16, w, true);
      ndv.setFloat32(o + 20, h, true);
    };
    writeNode(0, 1, 0, 1 | 8, 400, 600);       // ROW | HIT_TESTABLE
    writeNode(1, 10, 1, 2 | 8, 200, 2000);     // SCROLLABLE | HIT_TESTABLE (left)
    writeNode(2, 20, 1, 2 | 8, 200, 2000);     // SCROLLABLE | HIT_TESTABLE (right)
    lib.symbols.op_frame_loop_set_layout_nodes(loop, ptr(new Uint8Array(nodesBuf)), 3);
    lib.symbols.op_frame_loop_set_layer_scroll_bounds(loop, 10, 2000, 600);
    lib.symbols.op_frame_loop_set_layer_scroll_bounds(loop, 20, 2000, 600);

    // Drag ONLY the RIGHT scroll view (x = 300) upward by 150pt
    lib.symbols.op_frame_loop_push_touch(loop, 0, 300, 400, 0);
    lib.symbols.op_frame_loop_push_touch(loop, 1, 300, 250, 16);
    lib.symbols.op_frame_loop_push_touch(loop, 2, 300, 250, 32);

    // Push non-ASCII Unicode scalars (Korean + Emoji!) + IME marked/committed UTF-8
    lib.symbols.op_frame_loop_push_key(loop, 0xd55c, 0); // '한'
    lib.symbols.op_frame_loop_push_key(loop, 0x1f351, 0); // '🍑'
    const imeMark = new TextEncoder().encode('にほん');
    lib.symbols.op_frame_loop_set_ime_marked_text(loop, ptr(imeMark), BigInt(imeMark.byteLength), 3);
    const imeOut = new Uint8Array(64);
    const imeLen = new BigUint64Array(1);
    lib.symbols.op_frame_loop_get_ime_marked_text(loop, ptr(imeOut), 64n, ptr(imeLen));
    expect(new TextDecoder().decode(imeOut.subarray(0, Number(imeLen[0]!)))).toBe('にほん');

    const imeCommit = new TextEncoder().encode('日本');
    lib.symbols.op_frame_loop_commit_ime_text(loop, ptr(imeCommit), BigInt(imeCommit.byteLength));

    const telemetry = new Uint8Array(96);
    expect(lib.symbols.op_frame_loop_step(loop, 1n, 32.0, ptr(telemetry))).toBe(0);

    // Verify independent scroll offsets: layer 10 stayed at 0, layer 20 scrolled >= 140pt!
    const off10 = new Float64Array(1);
    const off20 = new Float64Array(1);
    const vel = new Float64Array(1);
    lib.symbols.op_frame_loop_get_layer_scroll_offset(loop, 10, ptr(off10), ptr(vel));
    lib.symbols.op_frame_loop_get_layer_scroll_offset(loop, 20, ptr(off20), ptr(vel));
    expect(off10[0]!).toBe(0);
    expect(off20[0]!).toBeGreaterThanOrEqual(140);

    // Verify op_frame_loop directly synced layer 20's bounds_y into op_compositor!
    const presBuf = new ArrayBuffer(192);
    expect(lib.symbols.op_comp_get_presentation_layer(comp, 20, 0.032, ptr(new Uint8Array(presBuf)))).toBe(0);
    const presBoundsY = new DataView(presBuf).getFloat64(40, true);
    expect(presBoundsY).toBeCloseTo(off20[0]!, 2);

    // Verify full UTF-8 buffer preserved Korean, emoji, and committed Japanese IME text!
    const txtBuf = new Uint8Array(256);
    const txtLen = new BigUint64Array(1);
    lib.symbols.op_frame_loop_get_text(loop, ptr(txtBuf), 256n, ptr(txtLen));
    expect(new TextDecoder().decode(txtBuf.subarray(0, Number(txtLen[0]!)))).toBe('한🍑日本');

    // Backspace deletes a full multi-byte UTF-8 character ('本'), not corrupting UTF-8!
    lib.symbols.op_frame_loop_push_key(loop, 0, 1);
    lib.symbols.op_frame_loop_step(loop, 2n, 48.0, ptr(telemetry));
    lib.symbols.op_frame_loop_get_text(loop, ptr(txtBuf), 256n, ptr(txtLen));
    expect(new TextDecoder().decode(txtBuf.subarray(0, Number(txtLen[0]!)))).toBe('한🍑日');

    lib.symbols.op_frame_loop_destroy(loop);
    lib.symbols.op_comp_destroy(comp);
  });

  test('OpenPeachMacHost loads and renders real OPCM commits via --opcm-file in headless mode', () => {
    if (process.platform !== 'darwin') return;
    const tmpDir = mkdtempSync(join(tmpdir(), 'openpeach-machost-opcm-'));
    try {
      // Build a real OPCM v2.1 commit creating a root layer
      const opcm = new Uint8Array(40);
      const dv = new DataView(opcm.buffer);
      dv.setUint32(0, 0x4d43504f, true);
      dv.setUint16(4, 2, true);
      dv.setUint16(6, 1, true);
      dv.setUint32(8, 24, true);
      dv.setUint32(12, 40, true);
      dv.setUint32(16, 1, true);
      dv.setUint32(20, 1, true);
      dv.setUint16(24, 1, true); // OP_CODE_CREATE
      dv.setUint16(26, 0, true);
      dv.setUint32(28, 16, true);
      dv.setUint32(32, 1, true);
      dv.setUint32(36, 5, true); // OP_KIND_ROOT
      const opcmPath = join(tmpDir, 'frame.opcm');
      writeFileSync(opcmPath, opcm);

      const buildDir = join(tmpDir, 'build');
      expect(Bun.spawnSync(['cmake', '-S', join(REPO_ROOT, 'native/hosts/macos'), '-B', buildDir]).exitCode).toBe(0);
      expect(Bun.spawnSync(['cmake', '--build', buildDir]).exitCode).toBe(0);

      const run = Bun.spawnSync([
        join(buildDir, 'openpeach_mac_host'),
        '--headless-frames',
        '30',
        '--opcm-file',
        opcmPath,
      ]);
      expect(run.exitCode).toBe(0);
      const json = JSON.parse(run.stdout.toString('utf8').trim()) as {
        commits_applied: number;
        direct_metal: boolean;
        frames: number;
        ts_boundary_calls: number;
      };
      expect(json.frames).toBe(30);
      expect(json.commits_applied).toBe(1);
      expect(json.ts_boundary_calls).toBe(0);
      expect(json.direct_metal).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20000);
});
