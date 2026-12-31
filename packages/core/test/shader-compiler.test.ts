import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ShaderRefusalError,
  compileMetallibAirToWgsl,
  compileMslToWgsl,
  parseMslToAst,
  runSpirvCrossMslBenchmark,
} from '../src/shader-compiler.ts';
import {
  generateWebGpuPipelinePrecompileManifest,
  probeGraphiteCanvasKit,
} from '../../../scripts/build-canvaskit-graphite.ts';

describe('Phase 5: Recursive-Descent MSL AST Compiler, AIR Decoder & WebGPU Pipeline Precompile', () => {
  test('allocates deterministic unique @location(N) across VertexOut and FragIn for [[user(name)]] fields', () => {
    const msl = `
      struct VertexOut {
        float4 pos [[position]];
        float2 uv [[user(texcoord)]];
        float3 normal [[user(normal)]];
        float4 tangent [[user(tangent)]];
        float3 worldPos [[user(worldPos)]];
      };
      struct FragIn {
        float4 pos [[position]];
        float2 uv [[user(texcoord)]];
        float3 normal [[user(normal)]];
        float4 tangent [[user(tangent)]];
        float3 worldPos [[user(worldPos)]];
      };
      vertex VertexOut vs_main(uint vid [[vertex_id]]) {
        VertexOut o;
        o.pos = float4(0.0, 0.0, 0.0, 1.0);
        o.uv = float2(0.0);
        o.normal = float3(0.0, 1.0, 0.0);
        o.tangent = float4(1.0, 0.0, 0.0, 1.0);
        o.worldPos = float3(0.0);
        return o;
      }
      fragment float4 fs_main(FragIn in [[stage_in]]) {
        return float4(normalize(in.normal), 1.0);
      }
    `;
    const ast = parseMslToAst(msl);
    expect(ast.declarations.length).toBe(4);

    const out = compileMslToWgsl(msl);
    expect(out.entryPoints).toEqual(['vs_main', 'fs_main']);
    // Must assign unique locations 0, 1, 2, 3 (NOT collapse all user(...) to @location(0))
    expect(out.wgsl).toContain('@location(0) uv: vec2<f32>,');
    expect(out.wgsl).toContain('@location(1) normal: vec3<f32>,');
    expect(out.wgsl).toContain('@location(2) tangent: vec4<f32>,');
    expect(out.wgsl).toContain('@location(3) worldPos: vec3<f32>,');
    // Both VertexOut and FragIn map matching user(...) keys to the exact same location
    const uvMatches = out.wgsl.match(/@location\(0\) uv: vec2<f32>,/g);
    const wpMatches = out.wgsl.match(/@location\(3\) worldPos: vec3<f32>,/g);
    expect(uvMatches?.length).toBe(2);
    expect(wpMatches?.length).toBe(2);
  });

  test('lowers local C++/MSL var/let declarations, helper functions, control flow, and explicit workgroup sizes', () => {
    const msl = `
      float3 fresnel(float cosT, float3 f0) {
        const float inv = saturate(1.0 - cosT);
        return f0 + (float3(1.0) - f0) * pow(inv, 5.0);
      }

      [[threads_per_threadgroup(32, 4, 1)]]
      kernel void cs_work(
        device float4* data [[buffer(0)]],
        uint3 gid [[thread_position_in_grid]]
      ) {
        float x = 1.0f;
        float3 n = normalize(data[gid.x].xyz);
        for (int i = 0; i < 4; i++) {
          if (x > 0.5) {
            n = fresnel(0.5, n);
          } else {
            n = n * 0.5;
          }
          x -= 0.25;
        }
        data[gid.x] = float4(n, 1.0);
      }
    `;
    const out = compileMslToWgsl(msl);
    expect(out.wgsl).toContain('fn fresnel(cosT: f32, f0: vec3<f32>) -> vec3<f32>');
    expect(out.wgsl).toContain('let inv: f32 = saturate(1.0 - cosT);');
    expect(out.wgsl).toContain('@compute @workgroup_size(32, 4, 1)');
    expect(out.wgsl).toContain('var x: f32 = 1.0;');
    expect(out.wgsl).toContain('var n: vec3<f32> = normalize(data[gid.x].xyz);');
    expect(out.wgsl).toContain('for (var i: i32 = 0; i < 4; i++)');
    expect(out.wgsl).toContain('var<storage, read_write> data: array<vec4<f32>>;');
  });

  test('refuses unsupported Metal features cleanly with typed ShaderRefusalError codes', () => {
    expect(() => compileMslToWgsl('kernel void rt() { raytracing::intersector i; }')).toThrow(ShaderRefusalError);
    expect(() => compileMslToWgsl('kernel void rt(raytracing::acceleration_structure<> a [[buffer(0)]]) {}')).toThrow(ShaderRefusalError);
    expect(() => compileMslToWgsl('[[object]] void obj_main() {}')).toThrow(ShaderRefusalError);
    expect(() => compileMslToWgsl('struct OnlyData { float x; };')).toThrow(ShaderRefusalError);
    expect(() => compileMetallibAirToWgsl(new Uint8Array([1, 2, 3, 4]))).toThrow(ShaderRefusalError);
  });

  test('SPIRV-Cross MSL corpus benchmark achieves 100% pass rate', () => {
    const bench = runSpirvCrossMslBenchmark();
    expect(bench.total).toBeGreaterThanOrEqual(12);
    expect(bench.passRatePct).toBe(100);
    expect(bench.failures).toEqual([]);
  });

  test('build-canvaskit-graphite generates valid WebGPU WGSL precompile manifest and probes cache state accurately', () => {
    const manifest = generateWebGpuPipelinePrecompileManifest();
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.target).toBe('webgpu-graphite');
    expect(manifest.pipelineCount).toBeGreaterThanOrEqual(5);
    expect(manifest.manifestHash).toHaveLength(64);
    for (const p of manifest.pipelines) {
      expect(p.wgsl).not.toContain('[[');
      expect(p.entryPoints.length).toBeGreaterThan(0);
      expect(p.wgslSha256).toHaveLength(64);
    }

    const tmpDir = mkdtempSync(join(tmpdir(), 'openpeach-ck-probe-'));
    try {
      // Empty cache -> not installed, not ready
      const emptyProbe = probeGraphiteCanvasKit(tmpDir);
      expect(emptyProbe.installed).toBe(false);
      expect(emptyProbe.readyForWebGpuGraphite).toBe(false);

      // Install synthetic valid Wasm + JS + manifest -> ready!
      writeFileSync(join(tmpDir, 'canvaskit-graphite.wasm'), new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
      writeFileSync(
        join(tmpDir, 'canvaskit-graphite.js'),
        'export function MakeGPUDeviceContext() { return navigator.gpu && MakeGPUCanvasContext(); }'
      );
      writeFileSync(join(tmpDir, 'webgpu-pipelines.manifest.json'), JSON.stringify(manifest));

      const readyProbe = probeGraphiteCanvasKit(tmpDir);
      expect(readyProbe.installed).toBe(true);
      expect(readyProbe.wasmValidMagic).toBe(true);
      expect(readyProbe.jsHasWebGpuBindings).toBe(true);
      expect(readyProbe.jsHasGraphiteSymbols).toBe(true);
      expect(readyProbe.manifestValid).toBe(true);
      expect(readyProbe.precompiledPipelineCount).toBe(manifest.pipelineCount);
      expect(readyProbe.readyForWebGpuGraphite).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
