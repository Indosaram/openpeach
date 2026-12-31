/**
 * @openpeach/core — SceneKit / RealityKit / Metal Real 3D Pixel Rendering Bridge
 *
 * Translates RealityKit / SceneKit / Metal 3D descriptors (`entities`, `nodes`,
 * `camera`, `lights`, `materials`, `meshes`, `obj`/`gltf` geometry) into native
 * C++ PBR 3D rasterizer calls (`op_3d_*` in `libopenpeach_compositor`) OR a
 * matching pure-TypeScript software PBR rasterizer fallback when the native
 * library is unavailable (e.g., browsers, non-built environments, or explicit fallback).
 */

import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import type { SceneNode } from './scene.ts';

export interface Scene3DCameraDescriptor {
  readonly eye?: readonly [number, number, number];
  /** RealityKit / Metal alias for `eye`. */
  readonly position?: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly up?: readonly [number, number, number];
  readonly fovDeg?: number;
  /** Alias for `fovDeg`. */
  readonly fovY?: number;
  readonly near?: number;
  readonly far?: number;
  readonly projection?: 'perspective' | 'orthographic';
  readonly orthoScale?: number;
}

export interface Scene3DLightDescriptor {
  readonly type: 'directional' | 'point';
  readonly direction?: readonly [number, number, number];
  readonly position?: readonly [number, number, number];
  readonly color?: readonly [number, number, number];
  readonly intensity?: number;
  readonly range?: number;
}

export interface Scene3DTextureDescriptor {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface Scene3DMaterialDescriptor {
  readonly r?: number;
  readonly g?: number;
  readonly b?: number;
  readonly a?: number;
  /** Alternative RGBA tuple `[r, g, b]` or `[r, g, b, a]`. */
  readonly baseColor?: readonly [number, number, number] | readonly [number, number, number, number];
  readonly opacity?: number;
  readonly metallic: number;
  readonly roughness: number;
  readonly texture?: Scene3DTextureDescriptor;
}

export interface Scene3DIndexedMeshData {
  readonly positions: Float32Array | readonly number[];
  readonly normals?: Float32Array | readonly number[];
  readonly uvs?: Float32Array | readonly number[];
  readonly indices?: Uint32Array | readonly number[];
}

export interface Scene3DGltfDescriptor {
  readonly json?: Record<string, unknown>;
  readonly positions?: Float32Array | readonly number[];
  readonly normals?: Float32Array | readonly number[];
  readonly uvs?: Float32Array | readonly number[];
  readonly indices?: Uint32Array | readonly number[];
}

export interface Scene3DMeshGeometryDescriptor {
  readonly mesh?: Scene3DIndexedMeshData;
  readonly obj?: string;
  readonly gltf?: Scene3DGltfDescriptor | string;
}

export interface Scene3DNodeDescriptor {
  readonly name?: string;
  readonly kind: 'box' | 'cube' | 'sphere' | 'plane' | 'cylinder' | 'mesh' | 'obj' | 'gltf' | string;
  readonly position: readonly [number, number, number];
  readonly size?: number;
  readonly width?: number;
  readonly depth?: number;
  readonly height?: number;
  readonly radius?: number;
  readonly segments?: number;
  readonly rings?: number;
  readonly rotationYRad?: number;
  readonly scale?: number | readonly [number, number, number];
  readonly modelMatrix?: readonly number[];
  readonly meshRef?: string;
  readonly materialRef?: string;
  readonly geometry?: Scene3DMeshGeometryDescriptor;
  readonly mesh?: Scene3DIndexedMeshData;
  readonly obj?: string;
  readonly gltf?: Scene3DGltfDescriptor | string;
  readonly material?: Scene3DMaterialDescriptor;
}

export interface Scene3DRenderDescriptor {
  readonly framework?: 'SceneKit' | 'RealityKit' | 'Metal' | string;
  readonly width: number;
  readonly height: number;
  readonly camera: Scene3DCameraDescriptor;
  readonly lights?: readonly Scene3DLightDescriptor[];
  readonly meshes?: Readonly<Record<string, Scene3DMeshGeometryDescriptor>>;
  readonly materials?: Readonly<Record<string, Scene3DMaterialDescriptor>>;
  readonly nodes?: readonly Scene3DNodeDescriptor[];
  /** RealityKit alias for `nodes`. */
  readonly entities?: readonly Scene3DNodeDescriptor[];
  /** Force pure-TS software rasterizer fallback (for testing/browser parity). */
  readonly forceSoftwareFallback?: boolean;
}

export interface Scene3DRenderResult {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly shadedPixels: number;
  readonly backend?: 'native' | 'software';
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
  op_3d_set_camera_ex?: (
    renderer: number,
    eyeX: number,
    eyeY: number,
    eyeZ: number,
    targetX: number,
    targetY: number,
    targetZ: number,
    upX: number,
    upY: number,
    upZ: number,
    fovDeg: number,
    nearPlane: number,
    farPlane: number,
    projectionMode: number,
    orthoScale: number
  ) => void;
  op_3d_clear_lights?: (renderer: number) => void;
  op_3d_add_directional_light?: (
    renderer: number,
    dx: number,
    dy: number,
    dz: number,
    r: number,
    g: number,
    b: number,
    intensity: number
  ) => void;
  op_3d_add_point_light?: (
    renderer: number,
    px: number,
    py: number,
    pz: number,
    r: number,
    g: number,
    b: number,
    intensity: number,
    range: number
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
  op_3d_add_mesh_rgba?: (
    renderer: number,
    verticesPtr: number,
    vertexCount: number,
    indicesPtr: number | null,
    indexCount: number,
    modelMatrixPtr: number | null,
    baseR: number,
    baseG: number,
    baseB: number,
    baseA: number,
    metallic: number,
    roughness: number,
    texRgbaPtr: number | null,
    texW: number,
    texH: number
  ) => number;
  op_3d_add_sphere_rgba?: (
    renderer: number,
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    segments: number,
    rings: number,
    r: number,
    g: number,
    b: number,
    a: number,
    metallic: number,
    roughness: number
  ) => void;
  op_3d_add_plane_rgba?: (
    renderer: number,
    cx: number,
    cy: number,
    cz: number,
    width: number,
    depth: number,
    rotYRad: number,
    r: number,
    g: number,
    b: number,
    a: number,
    metallic: number,
    roughness: number
  ) => void;
  op_3d_add_cylinder_rgba?: (
    renderer: number,
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    height: number,
    segments: number,
    r: number,
    g: number,
    b: number,
    a: number,
    metallic: number,
    roughness: number
  ) => void;
  op_3d_add_obj_mesh_rgba?: (
    renderer: number,
    objPtr: number,
    objLen: bigint,
    tx: number,
    ty: number,
    tz: number,
    scale: number,
    rotYRad: number,
    r: number,
    g: number,
    b: number,
    a: number,
    metallic: number,
    roughness: number,
    texRgbaPtr: number | null,
    texW: number,
    texH: number
  ) => number;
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
    // Ignore
  }

  try {
    const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '';
    if (cwd) {
      pushBuild(path.resolve(cwd, 'native/compositor/build'));
    }
  } catch {
    // Ignore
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
    const baseLib = ffi.dlopen(libPath, {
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

    const syms: Native3DSymbols = { ...(baseLib.symbols as unknown as Native3DSymbols) };

    // Probe Phase 5 extended C API symbols (available when libopenpeach_compositor is freshly built)
    try {
      const extLib = ffi.dlopen(libPath, {
        op_3d_set_camera_ex: {
          args: [
            'ptr',
            'f32', 'f32', 'f32',
            'f32', 'f32', 'f32',
            'f32', 'f32', 'f32',
            'f32', 'f32', 'f32',
            'u32', 'f32',
          ],
          returns: 'void',
        },
        op_3d_clear_lights: { args: ['ptr'], returns: 'void' },
        op_3d_add_directional_light: {
          args: ['ptr', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32'],
          returns: 'void',
        },
        op_3d_add_point_light: {
          args: ['ptr', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32'],
          returns: 'void',
        },
        op_3d_add_mesh_rgba: {
          args: [
            'ptr', 'ptr', 'u32', 'ptr', 'u32', 'ptr',
            'f32', 'f32', 'f32', 'f32', 'f32', 'f32',
            'ptr', 'u32', 'u32',
          ],
          returns: 'u32',
        },
        op_3d_add_sphere_rgba: {
          args: ['ptr', 'f32', 'f32', 'f32', 'f32', 'u32', 'u32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32'],
          returns: 'void',
        },
        op_3d_add_plane_rgba: {
          args: ['ptr', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32'],
          returns: 'void',
        },
        op_3d_add_cylinder_rgba: {
          args: ['ptr', 'f32', 'f32', 'f32', 'f32', 'f32', 'u32', 'f32', 'f32', 'f32', 'f32', 'f32', 'f32'],
          returns: 'void',
        },
        op_3d_add_obj_mesh_rgba: {
          args: [
            'ptr', 'ptr', 'u64',
            'f32', 'f32', 'f32', 'f32', 'f32',
            'f32', 'f32', 'f32', 'f32', 'f32', 'f32',
            'ptr', 'u32', 'u32',
          ],
          returns: 'u32',
        },
      });
      Object.assign(syms, extLib.symbols);
    } catch {
      // Older dylib without extended symbols — will use software fallback for extended features
    }

    native3D = syms;
    return { ffi, symbols: native3D };
  } catch {
    return null;
  }
}

export function isNative3DRendererAvailable(): boolean {
  return ensureNative3DLoaded() !== null;
}

// ============================================================================
// Geometry Generators, OBJ Parser, glTF Extractor & Pure-TS Software Rasterizer
// ============================================================================

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface ResolvedMaterial {
  r: number;
  g: number;
  b: number;
  a: number;
  metallic: number;
  roughness: number;
  texture?: Scene3DTextureDescriptor;
}

interface SoftwareTriangle {
  p0: Vec3;
  p1: Vec3;
  p2: Vec3;
  n0: Vec3;
  n1: Vec3;
  n2: Vec3;
  uv0: [number, number];
  uv1: [number, number];
  uv2: [number, number];
  mat: ResolvedMaterial;
}

function v3Add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function v3Sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function v3Scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}
function v3Mul(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x * b.x, y: a.y * b.y, z: a.z * b.z };
}
function v3Dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function v3Cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}
function v3Len(v: Vec3): number {
  return Math.sqrt(v3Dot(v, v));
}
function v3Norm(v: Vec3): Vec3 {
  const l = v3Len(v);
  return l > 1e-6 ? { x: v.x / l, y: v.y / l, z: v.z / l } : { x: 0, y: 0, z: 1 };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function resolveMaterial(
  node: Scene3DNodeDescriptor,
  materialsMap?: Readonly<Record<string, Scene3DMaterialDescriptor>>
): ResolvedMaterial {
  const m =
    node.material ??
    (node.materialRef && materialsMap ? materialsMap[node.materialRef] : undefined) ?? {
      r: 0.8,
      g: 0.8,
      b: 0.8,
      metallic: 0.1,
      roughness: 0.5,
    };
  const r = m.baseColor ? m.baseColor[0] : (m.r ?? 0.8);
  const g = m.baseColor ? m.baseColor[1] : (m.g ?? 0.8);
  const b = m.baseColor ? m.baseColor[2] : (m.b ?? 0.8);
  const a =
    m.opacity ??
    m.a ??
    (m.baseColor && m.baseColor.length === 4 ? m.baseColor[3] : undefined) ??
    1.0;
  return {
    r: clamp(r, 0, 1),
    g: clamp(g, 0, 1),
    b: clamp(b, 0, 1),
    a: clamp(a, 0, 1),
    metallic: clamp(m.metallic ?? 0.1, 0, 1),
    roughness: clamp(m.roughness ?? 0.5, 0.04, 1),
    texture: m.texture,
  };
}

function parseObjToIndexedMesh(objText: string): Scene3DIndexedMeshData {
  const posList: Array<[number, number, number]> = [];
  const normList: Array<[number, number, number]> = [];
  const uvList: Array<[number, number]> = [];
  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];

  const resolve = (raw: number, len: number) => (raw > 0 ? raw - 1 : raw < 0 ? len + raw : -1);

  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const tag = parts[0];
    if (tag === 'v' && parts.length >= 4) {
      posList.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
    } else if (tag === 'vn' && parts.length >= 4) {
      normList.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
    } else if (tag === 'vt' && parts.length >= 3) {
      uvList.push([Number(parts[1]), 1.0 - Number(parts[2])]);
    } else if (tag === 'f' && parts.length >= 4) {
      const fVerts: number[] = [];
      for (let i = 1; i < parts.length; i++) {
        const comps = parts[i]!.split('/');
        const pi = resolve(parseInt(comps[0] || '0', 10), posList.length);
        if (pi < 0 || pi >= posList.length) continue;
        const ti = comps[1] ? resolve(parseInt(comps[1], 10), uvList.length) : -1;
        const ni = comps[2] ? resolve(parseInt(comps[2], 10), normList.length) : -1;
        const p = posList[pi]!;
        const n = ni >= 0 && ni < normList.length ? normList[ni]! : [0, 0, 0];
        const uv = ti >= 0 && ti < uvList.length ? uvList[ti]! : [0, 0];
        const vIdx = outPos.length / 3;
        outPos.push(p[0], p[1], p[2]);
        outNorm.push(n[0]!, n[1]!, n[2]!);
        outUv.push(uv[0]!, uv[1]!);
        fVerts.push(vIdx);
      }
      for (let k = 1; k + 1 < fVerts.length; k++) {
        outIdx.push(fVerts[0]!, fVerts[k]!, fVerts[k + 1]!);
      }
    }
  }

  return {
    positions: new Float32Array(outPos),
    normals: new Float32Array(outNorm),
    uvs: new Float32Array(outUv),
    indices: new Uint32Array(outIdx),
  };
}

function parseGltfToIndexedMesh(gltfInput: Scene3DGltfDescriptor | string): Scene3DIndexedMeshData {
  if (typeof gltfInput !== 'string' && gltfInput.positions) {
    return {
      positions: gltfInput.positions,
      normals: gltfInput.normals,
      uvs: gltfInput.uvs,
      indices: gltfInput.indices,
    };
  }
  const doc =
    typeof gltfInput === 'string'
      ? (JSON.parse(gltfInput) as Record<string, any>)
      : ((gltfInput.json ?? gltfInput) as Record<string, any>);

  const buffers: Uint8Array[] = ((doc.buffers as Array<{ uri?: string }>) ?? []).map((b) => {
    if (b.uri && b.uri.startsWith('data:')) {
      const comma = b.uri.indexOf(',');
      if (comma >= 0) return new Uint8Array(Buffer.from(b.uri.slice(comma + 1), 'base64'));
    }
    return new Uint8Array(0);
  });

  const bufferViews = (doc.bufferViews as Array<{ buffer: number; byteOffset?: number; byteLength: number }>) ?? [];
  const accessors = (doc.accessors as Array<{
    bufferView: number;
    byteOffset?: number;
    componentType: number;
    count: number;
    type: string;
  }>) ?? [];

  const readAccessor = (accIdx: number): number[] => {
    const acc = accessors[accIdx];
    if (!acc) return [];
    const bv = bufferViews[acc.bufferView];
    if (!bv) return [];
    const buf = buffers[bv.buffer];
    if (!buf) return [];
    const offset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const comps = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC4' ? 4 : 1;
    const total = acc.count * comps;
    const dv = new DataView(buf.buffer, buf.byteOffset + offset, buf.byteLength - offset);
    const out: number[] = [];
    for (let i = 0; i < total; i++) {
      if (acc.componentType === 5126) out.push(dv.getFloat32(i * 4, true));
      else if (acc.componentType === 5125) out.push(dv.getUint32(i * 4, true));
      else if (acc.componentType === 5123) out.push(dv.getUint16(i * 2, true));
      else if (acc.componentType === 5121) out.push(dv.getUint8(i));
    }
    return out;
  };

  const prim = doc.meshes?.[0]?.primitives?.[0];
  if (!prim) return { positions: [], indices: [] };
  const positions = prim.attributes?.POSITION !== undefined ? readAccessor(prim.attributes.POSITION) : [];
  const normals = prim.attributes?.NORMAL !== undefined ? readAccessor(prim.attributes.NORMAL) : undefined;
  const uvs = prim.attributes?.TEXCOORD_0 !== undefined ? readAccessor(prim.attributes.TEXCOORD_0) : undefined;
  const indices = prim.indices !== undefined ? readAccessor(prim.indices) : undefined;
  return { positions, normals, uvs, indices };
}

function appendIndexedMeshTriangles(
  out: SoftwareTriangle[],
  mesh: Scene3DIndexedMeshData,
  node: Scene3DNodeDescriptor,
  mat: ResolvedMaterial
): void {
  const pos = mesh.positions;
  const vCount = Math.floor(pos.length / 3);
  if (vCount < 3) return;

  const [tx, ty, tz] = node.position;
  const rotY = Number.isFinite(node.rotationYRad) ? node.rotationYRad! : 0;
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const sx = Array.isArray(node.scale) ? node.scale[0] : (typeof node.scale === 'number' ? node.scale : 1);
  const sy = Array.isArray(node.scale) ? node.scale[1] : (typeof node.scale === 'number' ? node.scale : 1);
  const sz = Array.isArray(node.scale) ? node.scale[2] : (typeof node.scale === 'number' ? node.scale : 1);
  const m = node.modelMatrix;

  const xfPos = (x: number, y: number, z: number): Vec3 => {
    if (m && m.length >= 16) {
      return {
        x: m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
        y: m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
        z: m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
      };
    }
    const px = x * sx;
    const py = y * sy;
    const pz = z * sz;
    return { x: tx + px * c + pz * s, y: ty + py, z: tz - px * s + pz * c };
  };

  const xfNorm = (nx: number, ny: number, nz: number): Vec3 => {
    if (m && m.length >= 16) {
      return v3Norm({
        x: m[0]! * nx + m[4]! * ny + m[8]! * nz,
        y: m[1]! * nx + m[5]! * ny + m[9]! * nz,
        z: m[2]! * nx + m[6]! * ny + m[10]! * nz,
      });
    }
    return v3Norm({ x: nx * c + nz * s, y: ny, z: -nx * s + nz * c });
  };

  const emitTri = (i0: number, i1: number, i2: number) => {
    if (i0 >= vCount || i1 >= vCount || i2 >= vCount) return;
    const p0 = xfPos(pos[i0 * 3]!, pos[i0 * 3 + 1]!, pos[i0 * 3 + 2]!);
    const p1 = xfPos(pos[i1 * 3]!, pos[i1 * 3 + 1]!, pos[i1 * 3 + 2]!);
    const p2 = xfPos(pos[i2 * 3]!, pos[i2 * 3 + 1]!, pos[i2 * 3 + 2]!);
    const flatN = v3Norm(v3Cross(v3Sub(p1, p0), v3Sub(p2, p0)));

    const getN = (i: number): Vec3 => {
      if (!mesh.normals || i * 3 + 2 >= mesh.normals.length) return flatN;
      const nx = mesh.normals[i * 3]!;
      const ny = mesh.normals[i * 3 + 1]!;
      const nz = mesh.normals[i * 3 + 2]!;
      if (nx * nx + ny * ny + nz * nz < 1e-10) return flatN;
      return xfNorm(nx, ny, nz);
    };
    const getUv = (i: number): [number, number] => {
      if (!mesh.uvs || i * 2 + 1 >= mesh.uvs.length) return [0, 0];
      return [mesh.uvs[i * 2]!, mesh.uvs[i * 2 + 1]!];
    };

    out.push({
      p0, p1, p2,
      n0: getN(i0), n1: getN(i1), n2: getN(i2),
      uv0: getUv(i0), uv1: getUv(i1), uv2: getUv(i2),
      mat,
    });
  };

  if (mesh.indices && mesh.indices.length >= 3) {
    for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
      emitTri(mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!);
    }
  } else {
    for (let i = 0; i + 2 < vCount; i += 3) {
      emitTri(i, i + 1, i + 2);
    }
  }
}

function buildNodeTriangles(
  node: Scene3DNodeDescriptor,
  desc: Scene3DRenderDescriptor,
  out: SoftwareTriangle[]
): void {
  const mat = resolveMaterial(node, desc.materials);
  const geom = node.geometry ?? (node.meshRef && desc.meshes ? desc.meshes[node.meshRef] : undefined);
  const inlineMesh = node.mesh ?? geom?.mesh;
  const inlineObj = node.obj ?? geom?.obj;
  const inlineGltf = node.gltf ?? geom?.gltf;

  if (inlineMesh) {
    appendIndexedMeshTriangles(out, inlineMesh, node, mat);
    return;
  }
  if (inlineObj) {
    appendIndexedMeshTriangles(out, parseObjToIndexedMesh(inlineObj), node, mat);
    return;
  }
  if (inlineGltf) {
    appendIndexedMeshTriangles(out, parseGltfToIndexedMesh(inlineGltf), node, mat);
    return;
  }

  const [cx, cy, cz] = node.position;
  const size = Number.isFinite(node.size) && node.size! > 0 ? node.size! : 1.0;
  const rotY = Number.isFinite(node.rotationYRad) ? node.rotationYRad! : 0.0;
  const kind = node.kind.toLowerCase();

  if (kind === 'sphere') {
    const r = node.radius ?? size * 0.5;
    const segs = clamp(node.segments ?? 16, 4, 64);
    const rings = clamp(node.rings ?? 12, 3, 48);
    const pos: number[] = [];
    const norm: number[] = [];
    const uvs: number[] = [];
    const inds: number[] = [];
    for (let y = 0; y <= rings; y++) {
      const v = y / rings;
      const phi = v * Math.PI;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let x = 0; x <= segs; x++) {
        const u = x / segs;
        const theta = u * 2 * Math.PI;
        const nx = sp * Math.cos(theta);
        const ny = cp;
        const nz = sp * Math.sin(theta);
        pos.push(nx * r, ny * r, nz * r);
        norm.push(nx, ny, nz);
        uvs.push(u, v);
      }
    }
    for (let y = 0; y < rings; y++) {
      for (let x = 0; x < segs; x++) {
        const i0 = y * (segs + 1) + x;
        const i1 = i0 + 1;
        const i2 = i0 + (segs + 1);
        const i3 = i2 + 1;
        inds.push(i0, i2, i1, i1, i2, i3);
      }
    }
    appendIndexedMeshTriangles(out, { positions: pos, normals: norm, uvs, indices: inds }, node, mat);
    return;
  }

  if (kind === 'plane') {
    const hw = (node.width ?? size) * 0.5;
    const hd = (node.depth ?? size) * 0.5;
    appendIndexedMeshTriangles(
      out,
      {
        positions: [-hw, 0, hd, hw, 0, hd, hw, 0, -hd, -hw, 0, -hd],
        normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
        uvs: [0, 1, 1, 1, 1, 0, 0, 0],
        indices: [0, 1, 2, 0, 2, 3],
      },
      node,
      mat
    );
    return;
  }

  if (kind === 'cylinder') {
    const r = node.radius ?? size * 0.5;
    const hh = (node.height ?? size) * 0.5;
    const segs = clamp(node.segments ?? 16, 4, 64);
    const pos: number[] = [];
    const norm: number[] = [];
    const uvs: number[] = [];
    const inds: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const th = u * 2 * Math.PI;
      const nx = Math.cos(th);
      const nz = Math.sin(th);
      pos.push(nx * r, -hh, nz * r, nx * r, hh, nz * r);
      norm.push(nx, 0, nz, nx, 0, nz);
      uvs.push(u, 1, u, 0);
    }
    for (let i = 0; i < segs; i++) {
      const b = i * 2;
      inds.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
    appendIndexedMeshTriangles(out, { positions: pos, normals: norm, uvs, indices: inds }, node, mat);
    return;
  }

  // Default: cube / box
  const h = size * 0.5;
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const xf = (x: number, y: number, z: number): Vec3 => ({
    x: cx + x * c + z * s,
    y: cy + y,
    z: cz - x * s + z * c,
  });
  const pts: Vec3[] = [
    xf(-h, -h, h), xf(h, -h, h), xf(h, h, h), xf(-h, h, h),
    xf(-h, -h, -h), xf(h, -h, -h), xf(h, h, -h), xf(-h, h, -h),
  ];
  const quads: Array<[number, number, number, number]> = [
    [0, 1, 2, 3],
    [1, 5, 6, 2],
    [5, 4, 7, 6],
    [4, 0, 3, 7],
    [3, 2, 6, 7],
    [4, 5, 1, 0],
  ];
  for (const [q0, q1, q2, q3] of quads) {
    const a = pts[q0]!;
    const b = pts[q1]!;
    const d = pts[q2]!;
    const e = pts[q3]!;
    const n = v3Norm(v3Cross(v3Sub(b, a), v3Sub(d, a)));
    out.push({ p0: a, p1: b, p2: d, n0: n, n1: n, n2: n, uv0: [0, 1], uv1: [1, 1], uv2: [1, 0], mat });
    out.push({ p0: a, p1: d, p2: e, n0: n, n1: n, n2: n, uv0: [0, 1], uv1: [1, 0], uv2: [0, 0], mat });
  }
}

function sampleTextureRgba(
  tex: Scene3DTextureDescriptor,
  u: number,
  v: number
): [number, number, number, number] {
  const wu = u - Math.floor(u);
  const wv = v - Math.floor(v);
  const ix = Math.min(tex.width - 1, Math.max(0, Math.floor(wu * tex.width)));
  const iy = Math.min(tex.height - 1, Math.max(0, Math.floor(wv * tex.height)));
  const idx = (iy * tex.width + ix) * 4;
  return [
    (tex.rgba[idx] ?? 255) / 255,
    (tex.rgba[idx + 1] ?? 255) / 255,
    (tex.rgba[idx + 2] ?? 255) / 255,
    (tex.rgba[idx + 3] ?? 255) / 255,
  ];
}

/**
 * Pure-TypeScript software PBR rasterizer matching the native C++ `op_3d_renderer`
 * camera, lighting, UV sampling, depth buffering, and alpha-sorted translucency.
 */
export function render3DSceneSoftware(desc: Scene3DRenderDescriptor): Scene3DRenderResult {
  const w = Math.max(1, Math.min(4096, Math.round(desc.width)));
  const h = Math.max(1, Math.min(4096, Math.round(desc.height)));
  const pixels = w * h;
  const rgba = new Uint8Array(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    rgba[i * 4 + 0] = 16;
    rgba[i * 4 + 1] = 18;
    rgba[i * 4 + 2] = 24;
    rgba[i * 4 + 3] = 255;
  }

  const allNodes = [...(desc.nodes ?? []), ...(desc.entities ?? [])];
  if (allNodes.length === 0) {
    return { width: w, height: h, rgba, shadedPixels: 0, backend: 'software' };
  }

  const tris: SoftwareTriangle[] = [];
  for (const node of allNodes) {
    buildNodeTriangles(node, desc, tris);
  }
  if (tris.length === 0) {
    return { width: w, height: h, rgba, shadedPixels: 0, backend: 'software' };
  }

  const cam = desc.camera;
  const eyeArr = cam.eye ?? cam.position ?? [0, 1.5, 4.0];
  const eye: Vec3 = { x: eyeArr[0], y: eyeArr[1], z: eyeArr[2] };
  const target: Vec3 = { x: cam.target[0], y: cam.target[1], z: cam.target[2] };
  const upArr = cam.up ?? [0, 1, 0];
  let upHint = v3Norm({ x: upArr[0], y: upArr[1], z: upArr[2] });
  const fwd = v3Norm(v3Sub(target, eye));
  if (Math.abs(v3Dot(fwd, upHint)) > 0.999) upHint = { x: 0, y: 0, z: 1 };
  const right = v3Norm(v3Cross(fwd, upHint));
  const camUp = v3Cross(right, fwd);
  const aspect = w / h;
  const fovDeg = clamp(cam.fovDeg ?? cam.fovY ?? 55, 10, 150);
  const tanHalf = Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const isOrtho = cam.projection === 'orthographic';
  const orthoScale = Math.max(0.05, cam.orthoScale ?? 2.0);
  const nearZ = Math.max(0.005, cam.near ?? 0.05);
  const farZ = Math.max(nearZ + 0.1, cam.far ?? 200.0);

  const lights =
    desc.lights && desc.lights.length > 0
      ? desc.lights
      : [{ type: 'directional' as const, direction: [0.6, 0.9, 0.8] as const, color: [1, 1, 1] as const, intensity: 1.0 }];

  const zbuf = new Float32Array(pixels);
  zbuf.fill(Infinity);

  const opaque: SoftwareTriangle[] = [];
  const translucent: Array<{ depth: number; tri: SoftwareTriangle }> = [];
  for (const t of tris) {
    const hasAlpha = t.mat.a < 0.999 || Boolean(t.mat.texture);
    if (hasAlpha && t.mat.a < 0.999) {
      const c = v3Scale(v3Add(v3Add(t.p0, t.p1), t.p2), 1 / 3);
      translucent.push({ depth: v3Dot(v3Sub(c, eye), fwd), tri: t });
    } else {
      opaque.push(t);
    }
  }
  translucent.sort((a, b) => b.depth - a.depth);

  const project = (p: Vec3): { sx: number; sy: number; sz: number; iz: number } | null => {
    const rel = v3Sub(p, eye);
    const cz = v3Dot(rel, fwd);
    if (cz < nearZ || cz > farZ) return null;
    const cx = v3Dot(rel, right);
    const cy = v3Dot(rel, camUp);
    const ndcX = isOrtho ? cx / (orthoScale * aspect) : cx / (cz * tanHalf * aspect);
    const ndcY = isOrtho ? cy / orthoScale : cy / (cz * tanHalf);
    const sx = (ndcX * 0.5 + 0.5) * w;
    const sy = (0.5 - ndcY * 0.5) * h;
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    return { sx, sy, sz: cz, iz: isOrtho ? 1 : 1 / cz };
  };

  let shadedPixels = 0;

  const drawTri = (t: SoftwareTriangle, blendAlpha: boolean) => {
    const v0 = project(t.p0);
    const v1 = project(t.p1);
    const v2 = project(t.p2);
    if (!v0 || !v1 || !v2) return;
    const area = (v1.sx - v0.sx) * (v2.sy - v0.sy) - (v1.sy - v0.sy) * (v2.sx - v0.sx);
    if (Math.abs(area) < 1e-4) return;
    const invArea = 1 / area;

    const minX = Math.max(0, Math.min(w - 1, Math.floor(Math.min(v0.sx, v1.sx, v2.sx))));
    const maxX = Math.max(0, Math.min(w - 1, Math.ceil(Math.max(v0.sx, v1.sx, v2.sx))));
    const minY = Math.max(0, Math.min(h - 1, Math.floor(Math.min(v0.sy, v1.sy, v2.sy))));
    const maxY = Math.max(0, Math.min(h - 1, Math.ceil(Math.max(v0.sy, v1.sy, v2.sy))));

    const metallic = t.mat.metallic;
    const roughness = t.mat.roughness;
    const shininess = Math.max(4, (1 - roughness) * (1 - roughness) * 144 + 4);

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const fx = px + 0.5;
        const fy = py + 0.5;
        const w0 = ((v1.sx - fx) * (v2.sy - fy) - (v1.sy - fy) * (v2.sx - fx)) * invArea;
        const w1 = ((v2.sx - fx) * (v0.sy - fy) - (v2.sy - fy) * (v0.sx - fx)) * invArea;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;

        let depth: number;
        let b0 = w0;
        let b1 = w1;
        let b2 = w2;
        if (isOrtho) {
          depth = w0 * v0.sz + w1 * v1.sz + w2 * v2.sz;
        } else {
          const iz = w0 * v0.iz + w1 * v1.iz + w2 * v2.iz;
          if (!(iz > 1e-8)) continue;
          depth = 1 / iz;
          b0 = w0 * v0.iz * depth;
          b1 = w1 * v1.iz * depth;
          b2 = w2 * v2.iz * depth;
        }
        if (depth < nearZ || depth > farZ) continue;
        const idx = py * w + px;
        if (depth >= zbuf[idx]!) continue;

        const wp = v3Add(v3Add(v3Scale(t.p0, b0), v3Scale(t.p1, b1)), v3Scale(t.p2, b2));
        let n = v3Norm(v3Add(v3Add(v3Scale(t.n0, b0), v3Scale(t.n1, b1)), v3Scale(t.n2, b2)));
        const viewDir = isOrtho ? v3Scale(fwd, -1) : v3Norm(v3Sub(eye, wp));
        if (v3Dot(n, viewDir) < 0) n = v3Scale(n, -1);

        let tr = 1;
        let tg = 1;
        let tb = 1;
        let ta = 1;
        if (t.mat.texture) {
          const u = t.uv0[0] * b0 + t.uv1[0] * b1 + t.uv2[0] * b2;
          const v = t.uv0[1] * b0 + t.uv1[1] * b1 + t.uv2[1] * b2;
          [tr, tg, tb, ta] = sampleTextureRgba(t.mat.texture, u, v);
        }

        const albedo: Vec3 = {
          x: clamp(t.mat.r * tr, 0, 1),
          y: clamp(t.mat.g * tg, 0, 1),
          z: clamp(t.mat.b * tb, 0, 1),
        };
        const alpha = clamp(t.mat.a * ta, 0, 1);
        if (alpha <= 1e-4) continue;

        const f0: Vec3 = {
          x: 0.04 * (1 - metallic) + albedo.x * metallic,
          y: 0.04 * (1 - metallic) + albedo.y * metallic,
          z: 0.04 * (1 - metallic) + albedo.z * metallic,
        };

        let lit = v3Scale(albedo, 0.22);
        for (const l of lights) {
          const lCol: Vec3 = l.color
            ? { x: l.color[0], y: l.color[1], z: l.color[2] }
            : { x: 1, y: 1, z: 1 };
          const intensity = l.intensity ?? 1.0;
          let ldir: Vec3;
          let atten = intensity;
          if (l.type === 'point' && l.position) {
            const toL = v3Sub({ x: l.position[0], y: l.position[1], z: l.position[2] }, wp);
            const dist = v3Len(toL);
            ldir = dist > 1e-5 ? v3Scale(toL, 1 / dist) : { x: 0, y: 1, z: 0 };
            const ratio = dist / Math.max(0.1, l.range ?? 10);
            atten = intensity / (1 + ratio * ratio);
          } else {
            const d = l.direction ?? [0.6, 0.9, 0.8];
            ldir = v3Norm({ x: d[0], y: d[1], z: d[2] });
          }

          const ndotl = Math.max(0, v3Dot(n, ldir));
          if (ndotl <= 0) continue;
          const hvec = v3Norm(v3Add(ldir, viewDir));
          const ndoth = Math.max(0, v3Dot(n, hvec));
          const vdoth = clamp(v3Dot(viewDir, hvec), 0, 1);
          const fPow = Math.pow(1 - vdoth, 5);
          const fresnel: Vec3 = {
            x: f0.x + (1 - f0.x) * fPow,
            y: f0.y + (1 - f0.y) * fPow,
            z: f0.z + (1 - f0.z) * fPow,
          };
          const kd: Vec3 = {
            x: (1 - fresnel.x) * (1 - metallic),
            y: (1 - fresnel.y) * (1 - metallic),
            z: (1 - fresnel.z) * (1 - metallic),
          };
          const diff = v3Scale(v3Mul(kd, albedo), ndotl * 0.88);
          const spec = v3Scale(fresnel, Math.pow(ndoth, shininess) * (0.25 + 0.75 * (1 - roughness)) * ndotl);
          lit = v3Add(lit, v3Scale(v3Mul(v3Add(diff, spec), lCol), atten));
        }

        const sr = clamp(lit.x, 0, 1);
        const sg = clamp(lit.y, 0, 1);
        const sb = clamp(lit.z, 0, 1);

        if (blendAlpha && alpha < 0.999) {
          const invA = 1 - alpha;
          const dr = rgba[idx * 4 + 0]! / 255;
          const dg = rgba[idx * 4 + 1]! / 255;
          const db = rgba[idx * 4 + 2]! / 255;
          rgba[idx * 4 + 0] = Math.round(clamp((sr * alpha + dr * invA) * 255, 0, 255));
          rgba[idx * 4 + 1] = Math.round(clamp((sg * alpha + dg * invA) * 255, 0, 255));
          rgba[idx * 4 + 2] = Math.round(clamp((sb * alpha + db * invA) * 255, 0, 255));
          rgba[idx * 4 + 3] = 255;
        } else {
          zbuf[idx] = depth;
          rgba[idx * 4 + 0] = Math.round(sr * 255);
          rgba[idx * 4 + 1] = Math.round(sg * 255);
          rgba[idx * 4 + 2] = Math.round(sb * 255);
          rgba[idx * 4 + 3] = 255;
        }
        shadedPixels += 1;
      }
    }
  };

  for (const t of opaque) drawTri(t, false);
  for (const entry of translucent) drawTri(entry.tri, true);

  return { width: w, height: h, rgba, shadedPixels, backend: 'software' };
}

// ============================================================================
// PNG Encoding
// ============================================================================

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
    raw[y * (stride + 1)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idatData = new Uint8Array(deflateSync(raw));
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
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
 * Renders a SceneKit, RealityKit, or Metal `Scene3DRenderDescriptor` through
 * the native C++ PBR rasterizer (`libopenpeach_compositor`) when available,
 * seamlessly falling back to the matching pure-TS software rasterizer for
 * general meshes/textures/environments where native FFI is unavailable.
 */
export function render3DSceneDescriptorToRgba(desc: Scene3DRenderDescriptor): Scene3DRenderResult {
  const allNodes = [...(desc.nodes ?? []), ...(desc.entities ?? [])];
  if (desc.forceSoftwareFallback) {
    return render3DSceneSoftware(desc);
  }

  const loaded = ensureNative3DLoaded();
  if (!loaded) {
    return render3DSceneSoftware(desc);
  }

  const { ffi, symbols } = loaded;
  const hasExtendedNative = Boolean(
    symbols.op_3d_add_mesh_rgba &&
      symbols.op_3d_add_sphere_rgba &&
      symbols.op_3d_add_plane_rgba &&
      symbols.op_3d_add_cylinder_rgba &&
      symbols.op_3d_add_obj_mesh_rgba
  );

  const needsExtended = allNodes.some((n) => {
    const k = n.kind.toLowerCase();
    const mat = resolveMaterial(n, desc.materials);
    return (
      (k !== 'box' && k !== 'cube') ||
      Boolean(n.mesh || n.obj || n.gltf || n.geometry || n.meshRef || n.modelMatrix) ||
      Boolean(mat.texture) ||
      mat.a < 0.999
    );
  });

  if (needsExtended && !hasExtendedNative) {
    return render3DSceneSoftware(desc);
  }

  const width = Math.max(1, Math.min(4096, Math.round(desc.width)));
  const height = Math.max(1, Math.min(4096, Math.round(desc.height)));

  const renderer = symbols.op_3d_create(width, height);
  if (!renderer) {
    return render3DSceneSoftware(desc);
  }

  try {
    symbols.op_3d_clear_scene(renderer);
    const cam = desc.camera;
    const eye = cam.eye ?? cam.position ?? [0, 1.5, 4.0];
    const fov = cam.fovDeg ?? cam.fovY ?? 55;
    if (
      symbols.op_3d_set_camera_ex &&
      (cam.up || cam.near !== undefined || cam.far !== undefined || cam.projection === 'orthographic')
    ) {
      const up = cam.up ?? [0, 1, 0];
      symbols.op_3d_set_camera_ex(
        renderer,
        eye[0], eye[1], eye[2],
        cam.target[0], cam.target[1], cam.target[2],
        up[0], up[1], up[2],
        fov,
        cam.near ?? 0.05,
        cam.far ?? 200.0,
        cam.projection === 'orthographic' ? 1 : 0,
        cam.orthoScale ?? 2.0
      );
    } else {
      symbols.op_3d_set_camera(
        renderer,
        eye[0], eye[1], eye[2],
        cam.target[0], cam.target[1], cam.target[2],
        fov
      );
    }

    if (desc.lights && desc.lights.length > 0 && symbols.op_3d_clear_lights) {
      symbols.op_3d_clear_lights(renderer);
      for (const l of desc.lights) {
        const col = l.color ?? [1, 1, 1];
        const intensity = l.intensity ?? 1.0;
        if (l.type === 'point' && l.position && symbols.op_3d_add_point_light) {
          symbols.op_3d_add_point_light(
            renderer,
            l.position[0], l.position[1], l.position[2],
            col[0], col[1], col[2],
            intensity,
            l.range ?? 10.0
          );
        } else if (l.direction && symbols.op_3d_add_directional_light) {
          symbols.op_3d_add_directional_light(
            renderer,
            l.direction[0], l.direction[1], l.direction[2],
            col[0], col[1], col[2],
            intensity
          );
        }
      }
    }

    const submitIndexedNative = (
      mesh: Scene3DIndexedMeshData,
      node: Scene3DNodeDescriptor,
      mat: ResolvedMaterial
    ) => {
      const vCount = Math.floor(mesh.positions.length / 3);
      if (vCount < 3 || !symbols.op_3d_add_mesh_rgba) return;
      const packed = new Float32Array(vCount * 8);
      for (let i = 0; i < vCount; i++) {
        packed[i * 8 + 0] = mesh.positions[i * 3]!;
        packed[i * 8 + 1] = mesh.positions[i * 3 + 1]!;
        packed[i * 8 + 2] = mesh.positions[i * 3 + 2]!;
        if (mesh.normals && i * 3 + 2 < mesh.normals.length) {
          packed[i * 8 + 3] = mesh.normals[i * 3]!;
          packed[i * 8 + 4] = mesh.normals[i * 3 + 1]!;
          packed[i * 8 + 5] = mesh.normals[i * 3 + 2]!;
        }
        if (mesh.uvs && i * 2 + 1 < mesh.uvs.length) {
          packed[i * 8 + 6] = mesh.uvs[i * 2]!;
          packed[i * 8 + 7] = mesh.uvs[i * 2 + 1]!;
        }
      }
      const idxArr =
        mesh.indices && mesh.indices.length >= 3
          ? mesh.indices instanceof Uint32Array
            ? mesh.indices
            : new Uint32Array(mesh.indices)
          : null;
      let mat4: Float32Array | null = null;
      if (node.modelMatrix && node.modelMatrix.length >= 16) {
        mat4 = new Float32Array(node.modelMatrix.slice(0, 16));
      } else {
        const [tx, ty, tz] = node.position;
        const rotY = Number.isFinite(node.rotationYRad) ? node.rotationYRad! : 0;
        const c = Math.cos(rotY);
        const s = Math.sin(rotY);
        const sx = Array.isArray(node.scale) ? node.scale[0] : (typeof node.scale === 'number' ? node.scale : 1);
        const sy = Array.isArray(node.scale) ? node.scale[1] : (typeof node.scale === 'number' ? node.scale : 1);
        const sz = Array.isArray(node.scale) ? node.scale[2] : (typeof node.scale === 'number' ? node.scale : 1);
        // Column-major TRS matrix matching transformPoint4x4
        mat4 = new Float32Array([
          c * sx, 0, -s * sx, 0,
          0, sy, 0, 0,
          s * sz, 0, c * sz, 0,
          tx, ty, tz, 1,
        ]);
      }
      const tex = mat.texture;
      symbols.op_3d_add_mesh_rgba(
        renderer,
        ffi.ptr(packed),
        vCount,
        idxArr ? ffi.ptr(idxArr) : null,
        idxArr ? idxArr.length : 0,
        mat4 ? ffi.ptr(mat4) : null,
        mat.r, mat.g, mat.b, mat.a, mat.metallic, mat.roughness,
        tex ? ffi.ptr(tex.rgba) : null,
        tex ? tex.width : 0,
        tex ? tex.height : 0
      );
    };

    for (const node of allNodes) {
      const size = Number.isFinite(node.size) && node.size! > 0 ? node.size! : 1.0;
      const rotY = Number.isFinite(node.rotationYRad) ? node.rotationYRad! : 0.0;
      const mat = resolveMaterial(node, desc.materials);
      const geom = node.geometry ?? (node.meshRef && desc.meshes ? desc.meshes[node.meshRef] : undefined);
      const inlineMesh = node.mesh ?? geom?.mesh;
      const inlineObj = node.obj ?? geom?.obj;
      const inlineGltf = node.gltf ?? geom?.gltf;

      if (inlineMesh) {
        submitIndexedNative(inlineMesh, node, mat);
      } else if (inlineObj && symbols.op_3d_add_obj_mesh_rgba) {
        const objBytes = new TextEncoder().encode(inlineObj);
        const sc = typeof node.scale === 'number' ? node.scale : 1.0;
        const tex = mat.texture;
        symbols.op_3d_add_obj_mesh_rgba(
          renderer,
          ffi.ptr(objBytes),
          BigInt(objBytes.byteLength),
          node.position[0], node.position[1], node.position[2],
          sc, rotY,
          mat.r, mat.g, mat.b, mat.a, mat.metallic, mat.roughness,
          tex ? ffi.ptr(tex.rgba) : null,
          tex ? tex.width : 0,
          tex ? tex.height : 0
        );
      } else if (inlineGltf) {
        submitIndexedNative(parseGltfToIndexedMesh(inlineGltf), node, mat);
      } else {
        const kind = node.kind.toLowerCase();
        if (kind === 'sphere' && symbols.op_3d_add_sphere_rgba) {
          symbols.op_3d_add_sphere_rgba(
            renderer,
            node.position[0], node.position[1], node.position[2],
            node.radius ?? size * 0.5,
            node.segments ?? 16,
            node.rings ?? 12,
            mat.r, mat.g, mat.b, mat.a, mat.metallic, mat.roughness
          );
        } else if (kind === 'plane' && symbols.op_3d_add_plane_rgba) {
          symbols.op_3d_add_plane_rgba(
            renderer,
            node.position[0], node.position[1], node.position[2],
            node.width ?? size,
            node.depth ?? size,
            rotY,
            mat.r, mat.g, mat.b, mat.a, mat.metallic, mat.roughness
          );
        } else if (kind === 'cylinder' && symbols.op_3d_add_cylinder_rgba) {
          symbols.op_3d_add_cylinder_rgba(
            renderer,
            node.position[0], node.position[1], node.position[2],
            node.radius ?? size * 0.5,
            node.height ?? size,
            node.segments ?? 16,
            mat.r, mat.g, mat.b, mat.a, mat.metallic, mat.roughness
          );
        } else if (mat.texture || mat.a < 0.999) {
          // Textured or translucent cube routed through op_3d_add_mesh_rgba
          const h = size * 0.5;
          submitIndexedNative(
            {
              positions: [
                -h, -h, h,  h, -h, h,  h, h, h,  -h, h, h,
                 h, -h, -h, -h, -h, -h, -h, h, -h, h, h, -h,
                -h, h, h,   h, h, h,   h, h, -h, -h, h, -h,
                -h, -h, -h, h, -h, -h, h, -h, h, -h, -h, h,
                 h, -h, h,  h, -h, -h, h, h, -h,  h, h, h,
                -h, -h, -h, -h, -h, h, -h, h, h, -h, h, -h,
              ],
              uvs: [
                0, 1, 1, 1, 1, 0, 0, 0,
                0, 1, 1, 1, 1, 0, 0, 0,
                0, 1, 1, 1, 1, 0, 0, 0,
                0, 1, 1, 1, 1, 0, 0, 0,
                0, 1, 1, 1, 1, 0, 0, 0,
                0, 1, 1, 1, 1, 0, 0, 0,
              ],
              indices: [
                0, 1, 2, 0, 2, 3,
                4, 5, 6, 4, 6, 7,
                8, 9, 10, 8, 10, 11,
                12, 13, 14, 12, 14, 15,
                16, 17, 18, 16, 18, 19,
                20, 21, 22, 20, 22, 23,
              ],
            },
            node,
            mat
          );
        } else {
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
      }
    }

    const rgba = new Uint8Array(width * height * 4);
    const shadedPixels = symbols.op_3d_render_rgba(renderer, ffi.ptr(rgba), rgba.byteLength) >>> 0;
    return { width, height, rgba, shadedPixels, backend: 'native' };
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
  const totalNodes = (desc.nodes?.length ?? 0) + (desc.entities?.length ?? 0);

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
        nodeCount: totalNodes,
        backend: rendered.backend ?? 'native',
        ...(dataUrl ? { dataUrl } : {}),
      },
    },
    children: [],
  };
}
