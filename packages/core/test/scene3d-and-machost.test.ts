import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  build3DSceneLayerNode,
  isNative3DRendererAvailable,
  render3DSceneDescriptorToRgba,
  type Scene3DRenderDescriptor,
} from '../src/scene3d-bridge.ts';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

describe('SceneKit / RealityKit Real 3D Pixel Bridge + macOS Metal Host', () => {
  test('renders SceneKit / RealityKit 3D scene descriptors to real RGBA8888 pixels via libopenpeach_compositor', () => {
    expect(isNative3DRendererAvailable()).toBe(true);

    const desc: Scene3DRenderDescriptor = {
      framework: 'SceneKit',
      width: 160,
      height: 120,
      camera: {
        eye: [0, 1.5, 4.0],
        target: [0, 0, 0],
        fovDeg: 55,
      },
      nodes: [
        {
          name: 'HeroCube',
          kind: 'box',
          position: [-0.8, 0, 0],
          size: 1.2,
          rotationYRad: 0.45,
          material: { r: 0.95, g: 0.35, b: 0.2, metallic: 0.4, roughness: 0.25 },
        },
        {
          name: 'MetalCube',
          kind: 'box',
          position: [1.0, 0.1, -0.4],
          size: 0.9,
          rotationYRad: -0.35,
          material: { r: 0.25, g: 0.7, b: 0.95, metallic: 0.9, roughness: 0.15 },
        },
      ],
    };

    const result = render3DSceneDescriptorToRgba(desc);
    expect(result.width).toBe(160);
    expect(result.height).toBe(120);
    expect(result.rgba.byteLength).toBe(160 * 120 * 4);
    expect(result.shadedPixels).toBeGreaterThan(500);

    // Verify pixels contain non-background PBR-shaded colors (bg is RGBA 16,18,24,255)
    let nonBgCount = 0;
    for (let i = 0; i < result.rgba.byteLength; i += 4) {
      if (result.rgba[i] !== 16 || result.rgba[i + 1] !== 18 || result.rgba[i + 2] !== 24) {
        nonBgCount += 1;
      }
    }
    expect(nonBgCount).toBeGreaterThan(500);

    // Empty scene produces zero shaded pixels and studio dark slate background
    const empty = render3DSceneDescriptorToRgba({
      ...desc,
      nodes: [],
    });
    expect(empty.shadedPixels).toBe(0);
    expect(Array.from(empty.rgba.subarray(0, 4))).toEqual([16, 18, 24, 255]);
  });

  test('build3DSceneLayerNode produces an Image SceneNode with valid PNG bytes, stats, and optional data URL', () => {
    const desc: Scene3DRenderDescriptor = {
      framework: 'RealityKit',
      width: 96,
      height: 96,
      camera: { eye: [0, 1.2, 3.5], target: [0, 0, 0], fovDeg: 55 },
      nodes: [
        {
          name: 'RealityBox',
          kind: 'box',
          position: [0, 0, 0],
          size: 1.4,
          rotationYRad: 0.6,
          material: { r: 0.3, g: 0.85, b: 0.55, metallic: 0.2, roughness: 0.35 },
        },
      ],
    };

    const node = build3DSceneLayerNode(desc, { testID: 'rk-viewport' });
    expect(node.type).toBe('Image');
    expect(node.testID).toBe('rk-viewport');
    expect(node.style?.width).toBe(96);
    expect(node.style?.height).toBe(96);
    expect(node.imageBytes).toBeInstanceOf(Uint8Array);
    // PNG magic signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(node.imageBytes!.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const scene3d = node.props?.scene3d as {
      framework: string;
      width: number;
      height: number;
      shadedPixels: number;
      nodeCount: number;
      dataUrl?: string;
    };
    expect(scene3d.framework).toBe('RealityKit');
    expect(scene3d.width).toBe(96);
    expect(scene3d.height).toBe(96);
    expect(scene3d.shadedPixels).toBeGreaterThan(200);
    expect(scene3d.nodeCount).toBe(1);
    expect(scene3d.dataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    const noUrlNode = build3DSceneLayerNode(desc, { includeDataUrl: false });
    const noUrlMeta = noUrlNode.props?.scene3d as { dataUrl?: string };
    expect(noUrlMeta.dataUrl).toBeUndefined();
  });

  test('macOS Native 120Hz Host compiles cleanly with CMake and passes --headless-frames 120', () => {
    if (process.platform !== 'darwin') return;

    const hostSrc = readFileSync(join(REPO_ROOT, 'native/hosts/macos/OpenPeachMacHost.mm'), 'utf8');
    expect(hostSrc).toContain('id<MTLCommandQueue> commandQueue');
    expect(hostSrc).toContain('_uploadTextures[kUploadRingCount]');
    expect(hostSrc).toContain('MTLPixelFormatBGRA8Unorm');
    expect(hostSrc).toContain('dispatch_semaphore_t _inFlightSemaphore');
    expect(hostSrc).toContain('CFBridgingRetain');
    expect(hostSrc).toContain('op_comp_resize');
    expect(hostSrc).toContain('op_frame_loop_set_scroll_bounds');
    expect(hostSrc).toContain('addCompletedHandler:');
    expect(hostSrc).toContain('viewDidChangeBackingProperties');
    expect(hostSrc).toContain('op_comp_read_pixels');
    expect(hostSrc).toContain('replaceRegion:');
    expect(hostSrc).toContain('MTLBlitCommandEncoder');
    expect(hostSrc).toContain('acceptsFirstResponder');
    expect(hostSrc).toContain('mouseDown:');
    expect(hostSrc).toContain('mouseDragged:');
    expect(hostSrc).toContain('mouseUp:');
    expect(hostSrc).toContain('keyDown:');
    expect(hostSrc).toContain('op_frame_loop_push_touch');
    expect(hostSrc).toContain('op_frame_loop_push_key');

    const buildDir = mkdtempSync(join(tmpdir(), 'openpeach-machost-build-'));
    try {
      const cfg = Bun.spawnSync(
        ['cmake', '-S', join(REPO_ROOT, 'native/hosts/macos'), '-B', buildDir],
        { cwd: REPO_ROOT }
      );
      expect(cfg.exitCode).toBe(0);

      const build = Bun.spawnSync(['cmake', '--build', buildDir], { cwd: REPO_ROOT });
      expect(build.exitCode).toBe(0);
      const stderrText = new TextDecoder().decode(build.stderr);
      expect(stderrText).not.toContain('warning:');

      const run = Bun.spawnSync([join(buildDir, 'openpeach_mac_host'), '--headless-frames', '120'], {
        cwd: REPO_ROOT,
      });
      expect(run.exitCode).toBe(0);
      const stdout = new TextDecoder().decode(run.stdout).trim();
      const telemetry = JSON.parse(stdout) as {
        host: string;
        frames: number;
        under_budget: number;
        ts_boundary_calls: number;
      };
      expect(telemetry.host).toBe('macos');
      expect(telemetry.frames).toBe(120);
      expect(telemetry.ts_boundary_calls).toBe(0);
      expect(telemetry.under_budget).toBeGreaterThan(0);
    } finally {
      rmSync(buildDir, { recursive: true, force: true });
    }
  });

  test('Rust native crates CI workflow covers ubuntu-latest & macos-15 for both crates', () => {
    const yml = readFileSync(join(REPO_ROOT, '.github/workflows/native-rust-crates.yml'), 'utf8');
    expect(yml).toContain('ubuntu-latest');
    expect(yml).toContain('macos-15');
    expect(yml).toContain('native/shader-compiler');
    expect(yml).toContain('native/arm64-wasm');
    expect(yml).toContain('cargo test');
    expect(yml).toContain('cargo build --release');
    expect(yml).toContain('actions/upload-artifact@v4');
    // Ensure release staging excludes compiler .d dep-info files
    expect(yml).toContain('{a,rlib,so,dylib}');
    expect(yml).not.toContain('libopenpeach_shader_compiler.*');
  });
});
