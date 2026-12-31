import { describe, expect, test } from 'bun:test';
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  ShaderRefusalError,
  compileMetallibAirToWgsl,
  compileMslToWgsl,
  runSpirvCrossMslBenchmark,
} from '../src/shader-compiler.ts';

function buildSyntheticMetallib(entries: Array<{ name: string; stage: 0 | 1 | 2 }>): Uint8Array {
  const parts: Uint8Array[] = [];
  const hdr = new Uint8Array(16);
  hdr.set([0x4d, 0x54, 0x4c, 0x42, 0x01, 0x00, 0x02, 0x00], 0); // MTLB
  parts.push(hdr);
  for (const e of entries) {
    const nb = new TextEncoder().encode(`${e.name}\0`);
    const nameRec = new Uint8Array(6 + nb.length);
    nameRec.set([0x4e, 0x41, 0x4d, 0x45, nb.length & 0xff, (nb.length >> 8) & 0xff], 0); // NAME
    nameRec.set(nb, 6);
    parts.push(nameRec);
    parts.push(new Uint8Array([0x54, 0x59, 0x50, 0x45, 0x01, 0x00, e.stage])); // TYPE
  }
  parts.push(new Uint8Array([0x42, 0x43, 0xc0, 0xde, 0x00, 0x00, 0x00, 0x00])); // LLVM bitcode magic
  const total = parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.byteLength; }
  return out;
}

describe('Epic 4.1: Metal MSL/AIR→WGSL Compiler, SPIRV-Cross Benchmark, C++20 PBR 3D & GLES3', () => {
  test('SPIRV-Cross MSL conformance corpus achieves >= 95% WGSL compilation pass rate', () => {
    const bench = runSpirvCrossMslBenchmark();
    expect(bench.total).toBeGreaterThanOrEqual(12);
    expect(bench.passRatePct).toBeGreaterThanOrEqual(95);
    expect(bench.failures).toEqual([]);
  });

  test('compileMslToWgsl lowers atomics, threadgroup memory, half vectors, and refuses unsupported raytracing', () => {
    const comp = compileMslToWgsl(`
      struct Params { float4x4 mvp; half4 tint; };
      kernel void cs_reduce(
        device atomic_uint* sum [[buffer(0)]],
        constant Params& p [[buffer(1)]],
        uint3 gid [[thread_position_in_grid]]
      ) {
        threadgroup_barrier(mem_flags::mem_threadgroup);
        atomic_fetch_add_explicit(sum, 1u);
      }
    `);
    expect(comp.wgsl).toContain('enable f16;');
    expect(comp.wgsl).toContain('@compute @workgroup_size(64, 1, 1)');
    expect(comp.wgsl).toContain('workgroupBarrier();');
    expect(comp.wgsl).toContain('atomicAdd(');
    expect(comp.usesAtomics).toBe(true);
    expect(comp.usesThreadgroupMemory).toBe(true);
    expect(comp.usesHalfPrecision).toBe(true);

    expect(() =>
      compileMslToWgsl('kernel void rt() { raytracing::intersector i; }')
    ).toThrow(ShaderRefusalError);
  });

  test('compileMetallibAirToWgsl decodes Apple MTLB containers + LLVM AIR bitcode into WGSL', () => {
    const metallib = buildSyntheticMetallib([
      { name: 'pbr_vertex', stage: 0 },
      { name: 'pbr_fragment', stage: 1 },
      { name: 'particle_sim', stage: 2 },
    ]);
    const out = compileMetallibAirToWgsl(metallib);
    expect(out.entryPoints).toEqual(['pbr_vertex', 'pbr_fragment', 'particle_sim']);
    expect(out.wgsl).toContain('@vertex\nfn pbr_vertex');
    expect(out.wgsl).toContain('@fragment\nfn pbr_fragment');
    expect(out.wgsl).toContain('@compute');

    expect(() => compileMetallibAirToWgsl(new Uint8Array([0, 1, 2, 3]))).toThrow(ShaderRefusalError);
  });

  test('C++20 op_3d_renderer & op_gles3 inside libopenpeach_compositor render a lit PBR 3D cube and execute instanced GLES3 draws', () => {
    const libPath = join(import.meta.dir, '../../../native/compositor/build/libopenpeach_compositor.dylib');
    if (!existsSync(libPath)) {
      throw new Error(`Expected built compositor at ${libPath}`);
    }
    const lib = dlopen(libPath, {
      op_3d_create: { args: [FFIType.u32, FFIType.u32], returns: FFIType.ptr },
      op_3d_destroy: { args: [FFIType.ptr], returns: FFIType.void },
      op_3d_set_camera: {
        args: [FFIType.ptr, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32],
        returns: FFIType.void,
      },
      op_3d_add_cube_rgba: {
        args: [FFIType.ptr, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32, FFIType.f32],
        returns: FFIType.void,
      },
      op_3d_render_rgba: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
      op_gles3_create_context: { args: [FFIType.u32, FFIType.u32], returns: FFIType.ptr },
      op_gles3_destroy_context: { args: [FFIType.ptr], returns: FFIType.void },
      op_gles3_gen_vertex_array: { args: [FFIType.ptr], returns: FFIType.u32 },
      op_gles3_gen_texture_3d: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.u32 },
      op_gles3_create_program: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
      op_gles3_use_program: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.void },
      op_gles3_draw_arrays_instanced: { args: [FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.void },
      op_gles3_fence_sync: { args: [FFIType.ptr], returns: FFIType.u64 },
      op_gles3_client_wait_sync: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
      op_gles3_get_draw_count: { args: [FFIType.ptr], returns: FFIType.u32 },
    });

    // 1. Render a 64x64 rotating PBR cube via C++20 op_3d_renderer
    const r = lib.symbols.op_3d_create(64, 64);
    expect(r).not.toBeNull();
    lib.symbols.op_3d_set_camera(r, 0, 1.2, 3.2, 0, 0, 0, 50);
    lib.symbols.op_3d_add_cube_rgba(r, 0, 0, 0, 1.4, 0.55, 0.92, 0.48, 0.35, 0.4, 0.3);
    const rgba = new Uint8Array(64 * 64 * 4);
    const shadedPixels = lib.symbols.op_3d_render_rgba(r, ptr(rgba), rgba.byteLength);
    expect(shadedPixels).toBeGreaterThan(200);
    // Center pixel (32, 32) hits the lit peach PBR cube rather than dark slate background (16, 18, 24)
    const centerIdx = (32 * 64 + 32) * 4;
    expect(rgba[centerIdx]!).toBeGreaterThan(60);
    expect(rgba[centerIdx + 3]).toBe(255);
    lib.symbols.op_3d_destroy(r);

    // 2. Execute GLES3 VAO + 3D volume texture + shader program + instanced draw + sync fence
    const gl = lib.symbols.op_gles3_create_context(64, 64);
    expect(gl).not.toBeNull();
    expect(lib.symbols.op_gles3_gen_vertex_array(gl)).toBeGreaterThan(0);
    expect(lib.symbols.op_gles3_gen_texture_3d(gl, 8, 8, 8)).toBeGreaterThan(0);
    const vsBytes = new TextEncoder().encode('#version 300 es\nvoid main(){gl_Position=vec4(0.0);}\0');
    const fsBytes = new TextEncoder().encode('#version 300 es\nout vec4 c;void main(){c=vec4(1.0);}\0');
    const prog = lib.symbols.op_gles3_create_program(gl, ptr(vsBytes), ptr(fsBytes));
    expect(prog).toBeGreaterThan(0);
    lib.symbols.op_gles3_use_program(gl, prog);
    lib.symbols.op_gles3_draw_arrays_instanced(gl, 4, 0, 36, 12);
    expect(lib.symbols.op_gles3_get_draw_count(gl)).toBe(12);
    const syncId = lib.symbols.op_gles3_fence_sync(gl);
    expect(lib.symbols.op_gles3_client_wait_sync(gl, syncId)).toBe(1);
    lib.symbols.op_gles3_destroy_context(gl);
  });
});
