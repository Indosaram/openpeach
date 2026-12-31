#!/usr/bin/env bun
/**
 * On-demand Skia Graphite + WebGPU CanvasKit Builder & Pipeline Precompiler
 * (`scripts/build-canvaskit-graphite.ts`)
 *
 * Builds, probes, and generates WebGPU WGSL shader pipeline precompilation
 * manifests for custom Graphite CanvasKit Wasm artifacts inside
 * `.openpeach-cache/canvaskit-graphite/` (never into the base npm tarball,
 * preserving the <= 3.6 MiB CLI package budget).
 *
 * Usage:
 *   bun scripts/build-canvaskit-graphite.ts --check
 *   bun scripts/build-canvaskit-graphite.ts --probe
 *   bun scripts/build-canvaskit-graphite.ts --generate-manifest [output.json]
 *   bun scripts/build-canvaskit-graphite.ts --print-gn-args
 *   bun scripts/build-canvaskit-graphite.ts --build [--skia-src <path>]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compileMslToWgsl } from '../packages/core/src/shader-compiler.ts';

export const GRAPHITE_CANVASKIT_CACHE_DIR = path.resolve(
  process.cwd(),
  '.openpeach-cache',
  'canvaskit-graphite'
);

export const GRAPHITE_CANVASKIT_GN_ARGS: readonly string[] = [
  'is_official_build=true',
  'skia_enable_graphite=true',
  'skia_use_webgpu=true',
  'skia_enable_ganesh=false',
  'skia_enable_skparagraph=true',
  'skia_enable_skshaper=true',
  'skia_use_harfbuzz=true',
  'skia_use_icu=true',
  'skia_use_freetype=true',
  'skia_use_libpng_decode=true',
  'skia_use_libpng_encode=true',
  'skia_use_libwebp_decode=true',
  'skia_use_libjpeg_turbo_decode=true',
] as const;

export interface WebGpuPrecompilePipelineEntry {
  readonly id: string;
  readonly label: string;
  readonly stages: readonly ('vertex' | 'fragment' | 'compute')[];
  readonly entryPoints: readonly string[];
  readonly wgslSha256: string;
  readonly wgslByteLength: number;
  readonly wgsl: string;
}

export interface WebGpuPrecompileManifest {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly target: 'webgpu-graphite';
  readonly pipelineCount: number;
  readonly manifestHash: string;
  readonly pipelines: readonly WebGpuPrecompilePipelineEntry[];
}

export interface GraphiteCanvasKitStatus {
  cacheDir: string;
  wasmPath: string;
  jsPath: string;
  manifestPath: string;
  installed: boolean;
  manifestPresent: boolean;
  emccAvailable: boolean;
  gnArgs: readonly string[];
}

export interface GraphiteCanvasKitProbeReport {
  readonly installed: boolean;
  readonly wasmValidMagic: boolean;
  readonly wasmByteLength: number;
  readonly jsHasWebGpuBindings: boolean;
  readonly jsHasGraphiteSymbols: boolean;
  readonly manifestValid: boolean;
  readonly precompiledPipelineCount: number;
  readonly readyForWebGpuGraphite: boolean;
  readonly diagnostics: readonly string[];
}

const CORE_COMPOSITOR_MSL_PIPELINES: ReadonlyArray<{ id: string; label: string; msl: string }> = [
  {
    id: 'op_rrect_sdf',
    label: 'Rounded-Rect Continuous Corner SDF Fill',
    msl: `
      struct RRectUniforms { float4x4 mvp; float4 color; float4 rectParams; float cornerRadius; };
      struct VOut { float4 pos [[position]]; float2 localPos [[user(localPos)]]; };
      vertex VOut vs_rrect(constant RRectUniforms& u [[buffer(0)]], uint vid [[vertex_id]]) {
        VOut o;
        float2 p = float2(float(vid & 1u), float((vid >> 1u) & 1u));
        o.localPos = p * u.rectParams.zw;
        o.pos = u.mvp * float4(u.rectParams.xy + o.localPos, 0.0, 1.0);
        return o;
      }
      fragment float4 fs_rrect(VOut in [[stage_in]], constant RRectUniforms& u [[buffer(0)]]) {
        float2 halfSize = u.rectParams.zw * 0.5;
        float2 q = abs(in.localPos - halfSize) - (halfSize - float2(u.cornerRadius));
        float dist = length(max(q, float2(0.0))) + min(max(q.x, q.y), 0.0) - u.cornerRadius;
        float aa = saturate(0.5 - dist);
        return float4(u.color.rgb * u.color.a * aa, u.color.a * aa);
      }
    `,
  },
  {
    id: 'op_liquid_glass_blur',
    label: 'Liquid Glass Kawase Backdrop Blur + Specular Rim',
    msl: `
      struct GlassUniforms { float4 tint; float2 texelSize; float radius; float specularOpacity; };
      struct GlassOut { float4 pos [[position]]; float2 uv [[user(uv)]]; };
      vertex GlassOut vs_glass(uint vid [[vertex_id]]) {
        GlassOut o;
        float2 uv = float2(float((vid << 1u) & 2u), float(vid & 2u));
        o.uv = uv;
        o.pos = float4(uv * 2.0 - float2(1.0), 0.0, 1.0);
        return o;
      }
      fragment float4 fs_glass(
        GlassOut in [[stage_in]],
        constant GlassUniforms& u [[buffer(0)]],
        texture2d<float> backdrop [[texture(0)]],
        sampler linearSamp [[sampler(0)]]
      ) {
        float2 off = u.texelSize * u.radius;
        float4 c = backdrop.sample(linearSamp, in.uv) * 0.4;
        c += backdrop.sample(linearSamp, in.uv + float2(off.x, off.y)) * 0.15;
        c += backdrop.sample(linearSamp, in.uv + float2(-off.x, off.y)) * 0.15;
        c += backdrop.sample(linearSamp, in.uv + float2(off.x, -off.y)) * 0.15;
        c += backdrop.sample(linearSamp, in.uv + float2(-off.x, -off.y)) * 0.15;
        float rim = pow(saturate(1.0 - in.uv.y), 3.0) * u.specularOpacity;
        float3 tinted = mix(c.rgb, u.tint.rgb, u.tint.a) + float3(rim);
        return float4(tinted, 1.0);
      }
    `,
  },
  {
    id: 'op_glyph_atlas_subpixel',
    label: 'SkParagraph Subpixel Glyph Atlas Blit',
    msl: `
      struct GlyphOut { float4 pos [[position]]; float2 uv [[user(uv)]]; float4 color [[user(color)]]; };
      fragment float4 fs_glyph(
        GlyphOut in [[stage_in]],
        texture2d<float> atlas [[texture(0)]],
        sampler samp [[sampler(0)]]
      ) {
        float cov = atlas.sample(samp, in.uv).r;
        return float4(in.color.rgb * cov, in.color.a * cov);
      }
    `,
  },
  {
    id: 'op_linear_gradient',
    label: 'Multi-Stop Linear Gradient Shader',
    msl: `
      struct GradUniforms { float4 c0; float4 c1; float2 p0; float2 p1; };
      struct GradOut { float4 pos [[position]]; float2 localPos [[user(localPos)]]; };
      fragment float4 fs_gradient(GradOut in [[stage_in]], constant GradUniforms& g [[buffer(0)]]) {
        float2 d = g.p1 - g.p0;
        float denom = max(dot(d, d), 0.0001);
        float t = saturate(dot(in.localPos - g.p0, d) / denom);
        return mix(g.c0, g.c1, t);
      }
    `,
  },
  {
    id: 'op_pbr_mesh_3d',
    label: 'SceneKit / RealityKit PBR 3D Mesh Pipeline',
    msl: `
      struct MeshUniforms { float4x4 mvp; float4 baseColor; float3 lightDir; float metallic; float roughness; };
      struct MeshOut { float4 pos [[position]]; float3 normal [[user(normal)]]; float2 uv [[user(uv)]]; };
      fragment float4 fs_pbr_mesh(
        MeshOut in [[stage_in]],
        constant MeshUniforms& u [[buffer(0)]],
        texture2d<float> albedoTex [[texture(0)]],
        sampler s [[sampler(0)]]
      ) {
        float3 n = normalize(in.normal);
        float3 l = normalize(u.lightDir);
        float ndotl = saturate(dot(n, l));
        float4 texel = albedoTex.sample(s, in.uv);
        float3 albedo = texel.rgb * u.baseColor.rgb;
        float3 lit = albedo * (0.22 + ndotl * 0.85 * (1.0 - u.metallic * 0.5));
        return float4(lit, texel.a * u.baseColor.a);
      }
    `,
  },
];

export function generateWebGpuPipelinePrecompileManifest(): WebGpuPrecompileManifest {
  const pipelines: WebGpuPrecompilePipelineEntry[] = CORE_COMPOSITOR_MSL_PIPELINES.map((item) => {
    const compiled = compileMslToWgsl(item.msl);
    const wgslSha256 = crypto.createHash('sha256').update(compiled.wgsl, 'utf8').digest('hex');
    return {
      id: item.id,
      label: item.label,
      stages: compiled.stageKinds,
      entryPoints: compiled.entryPoints,
      wgslSha256,
      wgslByteLength: Buffer.byteLength(compiled.wgsl, 'utf8'),
      wgsl: compiled.wgsl,
    };
  });

  const manifestHash = crypto
    .createHash('sha256')
    .update(pipelines.map((p) => `${p.id}:${p.wgslSha256}`).join('\n'), 'utf8')
    .digest('hex');

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    target: 'webgpu-graphite',
    pipelineCount: pipelines.length,
    manifestHash,
    pipelines,
  };
}

export function checkGraphiteCanvasKitStatus(
  cacheDir = GRAPHITE_CANVASKIT_CACHE_DIR
): GraphiteCanvasKitStatus {
  const wasmPath = path.join(cacheDir, 'canvaskit-graphite.wasm');
  const jsPath = path.join(cacheDir, 'canvaskit-graphite.js');
  const manifestPath = path.join(cacheDir, 'webgpu-pipelines.manifest.json');
  const installed = fs.existsSync(wasmPath) && fs.existsSync(jsPath);
  const manifestPresent = fs.existsSync(manifestPath);
  const emccAvailable = Boolean(Bun.which('emcc'));
  return {
    cacheDir,
    wasmPath,
    jsPath,
    manifestPath,
    installed,
    manifestPresent,
    emccAvailable,
    gnArgs: GRAPHITE_CANVASKIT_GN_ARGS,
  };
}

export function probeGraphiteCanvasKit(
  cacheDir = GRAPHITE_CANVASKIT_CACHE_DIR
): GraphiteCanvasKitProbeReport {
  const status = checkGraphiteCanvasKitStatus(cacheDir);
  const diagnostics: string[] = [];
  let wasmValidMagic = false;
  let wasmByteLength = 0;
  let jsHasWebGpuBindings = false;
  let jsHasGraphiteSymbols = false;
  let manifestValid = false;
  let precompiledPipelineCount = 0;

  if (status.installed) {
    const wasmBytes = fs.readFileSync(status.wasmPath);
    wasmByteLength = wasmBytes.byteLength;
    wasmValidMagic =
      wasmBytes.byteLength >= 8 &&
      wasmBytes[0] === 0x00 &&
      wasmBytes[1] === 0x61 &&
      wasmBytes[2] === 0x73 &&
      wasmBytes[3] === 0x6d;
    if (!wasmValidMagic) {
      diagnostics.push(`Invalid Wasm binary header in ${status.wasmPath}`);
    }

    const jsText = fs.readFileSync(status.jsPath, 'utf8');
    jsHasWebGpuBindings = /WebGPU|MakeWebGPUCanvasSurface|MakeGPUDeviceContext|navigator\.gpu/.test(
      jsText
    );
    jsHasGraphiteSymbols = /MakeGPUCanvasContext|MakeGraphite|skia_enable_graphite|wgpu/.test(
      jsText
    );
    if (!jsHasWebGpuBindings) {
      diagnostics.push('canvaskit-graphite.js is missing WebGPU device/surface bindings.');
    }
    if (!jsHasGraphiteSymbols) {
      diagnostics.push('canvaskit-graphite.js does not expose Graphite WebGPU symbols.');
    }
  } else {
    diagnostics.push(
      `Graphite CanvasKit artifact not installed in ${status.cacheDir}. Run with --build --skia-src <path>.`
    );
  }

  if (status.manifestPresent) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(status.manifestPath, 'utf8')
      ) as Partial<WebGpuPrecompileManifest>;
      if (
        parsed.schemaVersion === 1 &&
        parsed.target === 'webgpu-graphite' &&
        Array.isArray(parsed.pipelines) &&
        parsed.pipelines.length > 0 &&
        parsed.pipelines.every(
          (p) =>
            typeof p.wgsl === 'string' &&
            p.wgsl.length > 0 &&
            typeof p.wgslSha256 === 'string' &&
            p.wgslSha256.length === 64
        )
      ) {
        manifestValid = true;
        precompiledPipelineCount = parsed.pipelines.length;
      } else {
        diagnostics.push('Precompile manifest failed schema/pipeline validation.');
      }
    } catch (err) {
      diagnostics.push(
        `Failed to parse precompile manifest: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else {
    diagnostics.push(
      `WebGPU pipeline manifest missing (${status.manifestPath}). Run with --generate-manifest.`
    );
  }

  const readyForWebGpuGraphite =
    status.installed &&
    wasmValidMagic &&
    jsHasWebGpuBindings &&
    jsHasGraphiteSymbols &&
    manifestValid;

  return {
    installed: status.installed,
    wasmValidMagic,
    wasmByteLength,
    jsHasWebGpuBindings,
    jsHasGraphiteSymbols,
    manifestValid,
    precompiledPipelineCount,
    readyForWebGpuGraphite,
    diagnostics,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.includes('--print-gn-args')) {
    console.log(GRAPHITE_CANVASKIT_GN_ARGS.join(' '));
    process.exit(0);
  }

  const status = checkGraphiteCanvasKitStatus();

  if (args.includes('--generate-manifest')) {
    const idx = args.indexOf('--generate-manifest');
    const customOut = args[idx + 1] && !args[idx + 1]!.startsWith('--') ? args[idx + 1] : null;
    const outPath = customOut ? path.resolve(customOut) : status.manifestPath;
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const manifest = generateWebGpuPipelinePrecompileManifest();
    fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(
      JSON.stringify(
        {
          outPath,
          pipelineCount: manifest.pipelineCount,
          manifestHash: manifest.manifestHash,
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  if (args.includes('--probe')) {
    const report = probeGraphiteCanvasKit();
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  }

  if (args.includes('--check') || args.length === 0) {
    console.log(JSON.stringify(status, null, 2));
    process.exit(0);
  }

  if (args.includes('--build')) {
    if (!status.emccAvailable) {
      console.error('Error: `emcc` (Emscripten SDK) is required to build custom Graphite CanvasKit.');
      process.exit(1);
    }
    const skiaIdx = args.indexOf('--skia-src');
    const skiaSrc =
      skiaIdx >= 0 && args[skiaIdx + 1]
        ? path.resolve(args[skiaIdx + 1]!)
        : path.resolve('.cache/skia-src');
    const compileScript = path.join(skiaSrc, 'modules', 'canvaskit', 'compile.sh');
    if (!fs.existsSync(compileScript)) {
      console.error(`Error: Skia compile.sh not found at ${compileScript}. Pass --skia-src <path>.`);
      process.exit(1);
    }
    fs.mkdirSync(status.cacheDir, { recursive: true });
    const proc = Bun.spawnSync(
      ['bash', compileScript, 'release', 'webgpu', 'no_webgl', 'skp_serializer'],
      {
        cwd: path.join(skiaSrc, 'modules', 'canvaskit'),
        env: { ...process.env, BUILD_DIR: status.cacheDir },
        stdout: 'inherit',
        stderr: 'inherit',
      }
    );
    if (proc.exitCode === 0) {
      const builtJs = [
        path.join(status.cacheDir, 'bin', 'canvaskit.js'),
        path.join(status.cacheDir, 'canvaskit.js'),
      ].find((p) => fs.existsSync(p));
      const builtWasm = [
        path.join(status.cacheDir, 'bin', 'canvaskit.wasm'),
        path.join(status.cacheDir, 'canvaskit.wasm'),
      ].find((p) => fs.existsSync(p));
      if (!builtJs || !builtWasm) {
        const missing = [!builtJs ? 'canvaskit.js' : null, !builtWasm ? 'canvaskit.wasm' : null]
          .filter(Boolean)
          .join(', ');
        console.error(
          `Error: Skia compile.sh exited 0 but expected Graphite CanvasKit artifact(s) are missing in ${status.cacheDir}: ${missing}.`
        );
        process.exit(1);
      }
      if (path.resolve(builtJs) !== path.resolve(status.jsPath)) {
        fs.copyFileSync(builtJs, status.jsPath);
      }
      if (path.resolve(builtWasm) !== path.resolve(status.wasmPath)) {
        fs.copyFileSync(builtWasm, status.wasmPath);
      }
      const manifest = generateWebGpuPipelinePrecompileManifest();
      fs.writeFileSync(status.manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    }
    process.exit(proc.exitCode);
  }
}
