/**
 * @openpeach/core — SceneKit / RealityKit Real 3D Pixel Rendering Bridge
 *
 * Binds the native C++ PBR software 3D rasterizer (`op_3d_*` in
 * `libopenpeach_compositor.{dylib,so}`) via `bun:ffi` to render SceneKit /
 * RealityKit scene descriptors into real RGBA8888 frames and compositor-ready
 * `SceneNode` image layers.
 */

import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import type { SceneNode } from './scene.ts';

export interface Scene3DCameraDescriptor {
  readonly eye: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly fovDeg: number;
}

export interface Scene3DMaterialDescriptor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a?: number;
  readonly metallic: number;
  readonly roughness: number;
}

export interface Scene3DNodeDescriptor {
  readonly name?: string;
  readonly kind: 'box' | 'cube' | 'sphere' | 'plane' | string;
  readonly position: readonly [number, number, number];
  readonly size: number;
  readonly rotationYRad: number;
  readonly material: Scene3DMaterialDescriptor;
}

export interface Scene3DRenderDescriptor {
  readonly framework?: 'SceneKit' | 'RealityKit' | string;
  readonly width: number;
  readonly height: number;
  readonly camera: Scene3DCameraDescriptor;
  readonly nodes: readonly Scene3DNodeDescriptor[];
}

export interface Scene3DRenderResult {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly shadedPixels: number;
}

export interface Build3DSceneLayerOptions {
  readonly includeDataUrl?: boolean;
  readonly testID?: string;
}

interface BunFfiModule {
  dlopen: (path: string, symbols: Record<string, unknown>) => { symbols: Record<string, (...args: any[]) => any> };
  ptr: (data: ArrayBufferView) => number;
  suffix: string;
}

interface Native3DSymbols {
  op_3d_create: (width: number, height: number) => number;
  op_3d_destroy: (renderer: number) => void;
  op_3d_clear_scene: (renderer: number) => void;
  op_3d_set_camera: (
    renderer: number,
    eyeX: number,
    eyeY: number,
    eyeZ: number,
    targetX: number,
    targetY: number,
    targetZ: number,
    fovDeg: number
  ) => void;
  op_3d_add_cube_rgba: (
    renderer: number,
    cx: number,
    cy: number,
    cz: number,
    size: number,
    rotYRad: number,
    r: number,
    g: number,
    b: number,
    metallic: number,
    roughness: number
  ) => void;
  op_3d_render_rgba: (renderer: number, outRgbaPtr: number, outCapacity: number) => number;
}

let bunFfi: BunFfiModule | null = null;
let native3D: Native3DSymbols | null = null;
let loadAttempted = false;

function loadBunFfiSync(): BunFfiModule | null {
  if (bunFfi) return bunFfi;
  try {
    const req = typeof require === 'function' ? require : null;
    if (req) {
      bunFfi = req('bun:' + 'ffi') as BunFfiModule;
      return bunFfi;
    }
  } catch {
    // Not running under Bun with bun:ffi
  }
  return null;
}

function resolveCandidateLibraryPaths(ext: string): string[] {
  const isWin = typeof process !== 'undefined' && process.platform === 'win32';
  const fileNames = isWin
    ? [`openpeach_compositor.${ext}`, `libopenpeach_compositor.${ext}`]
    : [`libopenpeach_compositor.${ext}`];
  const buildSubdirs = isWin ? ['', 'Release', 'Debug'] : [''];
  const candidates: string[] = [];

  const envPath = typeof process !== 'undefined' ? process.env.OPENPEACH_COMPOSITOR_LIB : undefined;
  if (envPath && envPath.trim().length > 0) {
    candidates.push(envPath.trim());
  }

  const pushBuild = (baseDir: string) => {
    for (const sub of buildSubdirs) {
      for (const fileName of fileNames) {
        candidates.push(sub ? path.join(baseDir, sub, fileName) : path.join(baseDir, fileName));
      }
    }
  };

  try {
    const moduleDir = typeof import.meta?.dir === 'string' ? import.meta.dir : '';
    if (moduleDir) {
      pushBuild(path.resolve(moduleDir, '../../../native/compositor/build'));
      pushBuild(path.resolve(moduleDir, '../../native/compositor/build'));
    }
  } catch {
    // Ignore import.meta.dir unavailable
  }

  try {
    const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '';
    if (cwd) {
      pushBuild(path.resolve(cwd, 'native/compositor/build'));
    }
  } catch {
    // Ignore cwd unavailable
  }

  return Array.from(new Set(candidates));
}

function ensureNative3DLoaded(): { ffi: BunFfiModule; symbols: Native3DSymbols } | null {
  if (native3D && bunFfi) return { ffi: bunFfi, symbols: native3D };
  if (loadAttempted) return null;
  loadAttempted = true;

  const ffi = loadBunFfiSync();
  if (!ffi) return null;

  const libPath = resolveCandidateLibraryPaths(ffi.suffix).find((p) => fs.existsSync(p));
  if (!libPath) return null;

  try {
    const lib = ffi.dlopen(libPath, {
      op_3d_create: { args: ['u32', 'u32'], returns: 'ptr' },
      op_3d_destroy: { args: ['ptr'], returns: 'void' },
      op_3d_clear_scene: { args: ['ptr'], returns: 'void' },
      op_3d_set_camera: {
        args: ['ptr', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32'],
        returns: 'void',
      },
      op_3d_add_cube_rgba: {
        args: ['ptr', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32'],
        returns: 'void',
      },
      op_3d_render_rgba: { args: ['ptr', 'ptr', 'u32'], returns: 'u32' },
    });
    native3D = lib.symbols as unknown as Native3DSymbols;
    return { ffi, symbols: native3D };
  } catch {
    return null;
  }
}

export function isNative3DRendererAvailable(): boolean {
  return ensureNative3DLoaded() !== null;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

/** Encodes raw tightly-packed RGBA8888 pixels into a valid PNG binary. */
export function encodeRgbaToPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idatData = new Uint8Array(deflateSync(raw));
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = makePngChunk('IHDR', ihdr);
  const cIdat = makePngChunk('IDAT', idatData);
  const cIend = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  out.set(sig, off);
  off += sig.length;
  out.set(cIhdr, off);
  off += cIhdr.length;
  out.set(cIdat, off);
  off += cIdat.length;
  out.set(cIend, off);
  return out;
}

export function encodeRgbaToPngDataUrl(width: number, height: number, rgba: Uint8Array): string {
  const png = encodeRgbaToPng(width, height, rgba);
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
}

/**
 * Renders a SceneKit or RealityKit `Scene3DRenderDescriptor` through the native
 * C++ PBR rasterizer (`libopenpeach_compositor`) and returns raw RGBA8888 pixels.
 */
export function render3DSceneDescriptorToRgba(desc: Scene3DRenderDescriptor): Scene3DRenderResult {
  const loaded = ensureNative3DLoaded();
  if (!loaded) {
    throw new Error(
      'Native 3D renderer (libopenpeach_compositor) is unavailable. Build native/compositor first.'
    );
  }
  const { ffi, symbols } = loaded;
  const width = Math.max(1, Math.min(4096, Math.round(desc.width)));
  const height = Math.max(1, Math.min(4096, Math.round(desc.height)));

  const renderer = symbols.op_3d_create(width, height);
  if (!renderer) {
    throw new Error(`op_3d_create(${width}, ${height}) returned null`);
  }

  try {
    symbols.op_3d_clear_scene(renderer);
    const cam = desc.camera;
    symbols.op_3d_set_camera(
      renderer,
      cam.eye[0],
      cam.eye[1],
      cam.eye[2],
      cam.target[0],
      cam.target[1],
      cam.target[2],
      cam.fovDeg
    );

    for (const node of desc.nodes) {
      const size = Number.isFinite(node.size) && node.size > 0 ? node.size : 1.0;
      const rotY = Number.isFinite(node.rotationYRad) ? node.rotationYRad : 0.0;
      const mat = node.material;
      symbols.op_3d_add_cube_rgba(
        renderer,
        node.position[0],
        node.position[1],
        node.position[2],
        size,
        rotY,
        mat.r,
        mat.g,
        mat.b,
        mat.metallic,
        mat.roughness
      );
    }

    const rgba = new Uint8Array(width * height * 4);
    const shadedPixels = symbols.op_3d_render_rgba(renderer, ffi.ptr(rgba), rgba.byteLength) >>> 0;
    return { width, height, rgba, shadedPixels };
  } finally {
    symbols.op_3d_destroy(renderer);
  }
}

/**
 * Renders a 3D scene descriptor and wraps the real RGBA frame as a compositor
 * `Image` `SceneNode` carrying real rendered frame stats and an optional PNG data URL.
 */
export function build3DSceneLayerNode(
  desc: Scene3DRenderDescriptor,
  options: Build3DSceneLayerOptions = {}
): SceneNode {
  const rendered = render3DSceneDescriptorToRgba(desc);
  const pngBytes = encodeRgbaToPng(rendered.width, rendered.height, rendered.rgba);
  const pngBase64 = Buffer.from(pngBytes).toString('base64');
  const includeDataUrl = options.includeDataUrl ?? true;
  const dataUrl = includeDataUrl ? `data:image/png;base64,${pngBase64}` : undefined;

  const rect = { x: 0, y: 0, width: rendered.width, height: rendered.height };

  return {
    type: 'Image',
    testID: options.testID ?? `openpeach-3d-${(desc.framework ?? 'scene').toLowerCase()}`,
    imageBytes: pngBytes,
    imageBase64: pngBase64,
    contentMode: 'cover',
    style: {
      width: rendered.width,
      height: rendered.height,
    },
    modelRect: rect,
    presentationRect: { ...rect },
    presentationTransform: {
      translateX: 0,
      translateY: 0,
      scale: 1,
      scaleX: 1,
      scaleY: 1,
      rotate: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      opacity: 1,
    },
    props: {
      scene3d: {
        framework: desc.framework ?? 'SceneKit',
        width: rendered.width,
        height: rendered.height,
        shadedPixels: rendered.shadedPixels,
        nodeCount: desc.nodes.length,
        ...(dataUrl ? { dataUrl } : {}),
      },
    },
    children: [],
  };
}
