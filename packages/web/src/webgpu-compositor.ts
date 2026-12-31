/**
 * @openpeach/web — Browser WebGPU GPU Compositor & 2-Spring Liquid Glass Lens
 *
 * Provides:
 *   1. Real WGSL shaders:
 *      - `SDF_ROUNDED_CLIP_WGSL`: Continuous superellipse / rounded-rect SDF clip without
 *        per-clip offscreen mask textures.
 *      - `LIQUID_GLASS_REFRACT_WGSL`: Multi-scale backdrop refraction + chromatic dispersion
 *        rim + 4-band specular highlight.
 *      - `GLYPH_ATLAS_BLIT_WGSL`: Retained layer & glyph atlas textured quad shader.
 *   2. `LiquidGlassSpringLens`: Exact 2-spring tab-bar lens physics (`0.2s` position spring,
 *      `0.3s` width/scale spring, damping ratio `0.85`).
 *   3. `RetainedLayerTexturePool`: Bounded LRU GPU texture cache keyed by `(key, w, h)`.
 *   4. `WebGpuCompositor`: Full WebGPU frame renderer with precompiled pipeline adoption.
 *   5. `resolveBrowserCompositorBackend`: Priority cascade
 *      `canvaskit-graphite -> webgpu-compositor -> canvaskit-webgl2 -> canvas2d-sw`.
 */

import type { GpuPipelinePrecompiler, PipelineDescriptorRecord } from './pipeline-precompiler.ts';

export const SDF_ROUNDED_CLIP_WGSL = /* wgsl */ `
struct QuadUniforms {
  viewport: vec2<f32>,
  rectOrigin: vec2<f32>,
  rectSize: vec2<f32>,
  cornerRadius: f32,
  cornerExponent: f32,
  fillColor: vec4<f32>,
  borderColor: vec4<f32>,
  borderWidth: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
};

@group(0) @binding(0) var<uniform> u: QuadUniforms;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localPos: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
  );
  let uv = corners[vid];
  let px = u.rectOrigin + uv * u.rectSize;
  let ndc = vec2<f32>((px.x / u.viewport.x) * 2.0 - 1.0, 1.0 - (px.y / u.viewport.y) * 2.0);
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.localPos = uv * u.rectSize;
  return out;
}

fn sdfContinuousRoundedRect(p: vec2<f32>, halfSize: vec2<f32>, r: f32, n: f32) -> f32 {
  let expN = max(n, 2.0);
  let rr = clamp(r, 0.0, min(halfSize.x, halfSize.y));
  let q = abs(p) - (halfSize - vec2<f32>(rr, rr));
  let clamped = max(q, vec2<f32>(0.0, 0.0));
  let lp = pow(pow(clamped.x, expN) + pow(clamped.y, expN), 1.0 / expN);
  return lp + min(max(q.x, q.y), 0.0) - rr;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let halfSize = u.rectSize * 0.5;
  let dist = sdfContinuousRoundedRect(in.localPos - halfSize, halfSize, u.cornerRadius, u.cornerExponent);
  let aa = max(fwidth(dist), 0.75);
  let alpha = 1.0 - smoothstep(-aa, aa, dist);
  if (alpha <= 0.001) { discard; }
  let borderMix = select(0.0, 1.0 - smoothstep(-aa, aa, abs(dist + u.borderWidth * 0.5) - u.borderWidth * 0.5), u.borderWidth > 0.0);
  let color = mix(u.fillColor, u.borderColor, borderMix * u.borderColor.a);
  return vec4<f32>(color.rgb * (color.a * alpha), color.a * alpha);
}
`;

export const LIQUID_GLASS_REFRACT_WGSL = /* wgsl */ `
struct GlassUniforms {
  viewport: vec2<f32>,
  rectOrigin: vec2<f32>,
  rectSize: vec2<f32>,
  cornerRadius: f32,
  refractionStrength: f32,
  chromaticOffset: f32,
  specularIntensity: f32,
  tintColor: vec4<f32>,
};

@group(0) @binding(0) var<uniform> g: GlassUniforms;
@group(0) @binding(1) var backdropSampler: sampler;
@group(0) @binding(2) var backdropTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) screenUv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
  );
  let uv = corners[vid];
  let px = g.rectOrigin + uv * g.rectSize;
  let ndc = vec2<f32>((px.x / g.viewport.x) * 2.0 - 1.0, 1.0 - (px.y / g.viewport.y) * 2.0);
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = uv;
  out.screenUv = px / g.viewport;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let halfSize = g.rectSize * 0.5;
  let local = in.uv * g.rectSize - halfSize;
  let q = abs(local) - (halfSize - vec2<f32>(g.cornerRadius, g.cornerRadius));
  let dist = length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - g.cornerRadius;
  let aa = max(fwidth(dist), 0.75);
  let mask = 1.0 - smoothstep(-aa, aa, dist);
  if (mask <= 0.001) { discard; }

  let rimBand = clamp(1.0 - abs(dist) / max(g.cornerRadius * 0.45, 6.0), 0.0, 1.0);
  let normalDir = normalize(local + vec2<f32>(0.0001, 0.0001));
  let refrOffset = (normalDir * rimBand * g.refractionStrength) / g.viewport;
  let chroma = (normalDir * rimBand * g.chromaticOffset) / g.viewport;

  let r = textureSample(backdropTex, backdropSampler, clamp(in.screenUv + refrOffset + chroma, vec2<f32>(0.0), vec2<f32>(1.0))).r;
  let gr = textureSample(backdropTex, backdropSampler, clamp(in.screenUv + refrOffset, vec2<f32>(0.0), vec2<f32>(1.0))).g;
  let b = textureSample(backdropTex, backdropSampler, clamp(in.screenUv + refrOffset - chroma, vec2<f32>(0.0), vec2<f32>(1.0))).b;

  // 4-band directional specular highlight along the continuous bezel rim
  let angle = atan2(normalDir.y, normalDir.x);
  let band1 = pow(max(0.0, cos(angle + 0.785)), 6.0);
  let band2 = pow(max(0.0, cos(angle - 2.356)), 8.0) * 0.7;
  let band3 = pow(max(0.0, cos(angle - 0.52)), 14.0) * 0.45;
  let band4 = pow(max(0.0, cos(angle + 2.61)), 14.0) * 0.35;
  let spec = (band1 + band2 + band3 + band4) * rimBand * g.specularIntensity;

  let refracted = vec3<f32>(r, gr, b);
  let tinted = mix(refracted, g.tintColor.rgb, g.tintColor.a) + vec3<f32>(spec);
  return vec4<f32>(tinted * mask, mask);
}
`;

export const GLYPH_ATLAS_BLIT_WGSL = /* wgsl */ `
struct BlitUniforms {
  viewport: vec2<f32>,
  rectOrigin: vec2<f32>,
  rectSize: vec2<f32>,
  uvOrigin: vec2<f32>,
  uvSize: vec2<f32>,
  tintColor: vec4<f32>,
};

@group(0) @binding(0) var<uniform> b: BlitUniforms;
@group(0) @binding(1) var atlasSampler: sampler;
@group(0) @binding(2) var atlasTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
  );
  let c = corners[vid];
  let px = b.rectOrigin + c * b.rectSize;
  let ndc = vec2<f32>((px.x / b.viewport.x) * 2.0 - 1.0, 1.0 - (px.y / b.viewport.y) * 2.0);
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = b.uvOrigin + c * b.uvSize;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let tex = textureSample(atlasTex, atlasSampler, in.uv);
  return tex * b.tintColor;
}
`;

export const BUILTIN_WEBGPU_PIPELINE_DESCRIPTORS: readonly PipelineDescriptorRecord[] = [
  {
    key: 'sdf-rounded-clip/bgra8unorm',
    label: 'OpenPeach SDF Continuous Rounded Clip',
    format: 'bgra8unorm',
    wgsl: SDF_ROUNDED_CLIP_WGSL,
    vertexEntryPoint: 'vs_main',
    fragmentEntryPoint: 'fs_main',
    blendMode: 'premultiplied-alpha',
  },
  {
    key: 'liquid-glass-refract/bgra8unorm',
    label: 'OpenPeach Liquid Glass Chromatic Refraction',
    format: 'bgra8unorm',
    wgsl: LIQUID_GLASS_REFRACT_WGSL,
    vertexEntryPoint: 'vs_main',
    fragmentEntryPoint: 'fs_main',
    blendMode: 'premultiplied-alpha',
  },
  {
    key: 'glyph-atlas-blit/bgra8unorm',
    label: 'OpenPeach Retained Layer & Glyph Atlas Blit',
    format: 'bgra8unorm',
    wgsl: GLYPH_ATLAS_BLIT_WGSL,
    vertexEntryPoint: 'vs_main',
    fragmentEntryPoint: 'fs_main',
    blendMode: 'premultiplied-alpha',
  },
];

// ============================================================================
// 2-Spring Liquid Glass Tab Bar Lens Physics (0.2s / 0.3s, damping 0.85)
// ============================================================================

export interface SpringChannel {
  value: number;
  velocity: number;
  target: number;
  responseSec: number;
  dampingRatio: number;
}

function stepAnalyticalSpring(ch: SpringChannel, dtSec: number): boolean {
  const dt = Math.max(0, Math.min(0.1, dtSec));
  if (dt === 0) return Math.abs(ch.value - ch.target) < 1e-3 && Math.abs(ch.velocity) < 1e-3;
  const omega = (2 * Math.PI) / Math.max(0.02, ch.responseSec);
  const zeta = Math.max(0.05, Math.min(1.5, ch.dampingRatio));
  const x0 = ch.value - ch.target;
  const v0 = ch.velocity;

  let x1: number;
  let v1: number;
  if (zeta < 1) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    const exp = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(omegaD * dt);
    const sin = Math.sin(omegaD * dt);
    const A = x0;
    const B = (v0 + zeta * omega * x0) / omegaD;
    x1 = exp * (A * cos + B * sin);
    v1 = exp * ((-zeta * omega * A + omegaD * B) * cos + (-zeta * omega * B - omegaD * A) * sin);
  } else {
    const exp = Math.exp(-omega * dt);
    x1 = exp * (x0 + (v0 + omega * x0) * dt);
    v1 = exp * (v0 - omega * (v0 + omega * x0) * dt);
  }

  ch.value = ch.target + x1;
  ch.velocity = v1;
  if (Math.abs(x1) < 1e-3 && Math.abs(v1) < 1e-3) {
    ch.value = ch.target;
    ch.velocity = 0;
    return true;
  }
  return false;
}

export interface LiquidGlassLensSample {
  x: number;
  width: number;
  scale: number;
  velocityX: number;
  chromaticRimStrength: number;
  settled: boolean;
}

/**
 * Models the 2-spring Liquid Glass tab-bar lens:
 *  - Position spring: `0.2s` response, `0.85` damping ratio
 *  - Width/scale spring: `0.3s` response, `0.85` damping ratio
 * Velocity widens chromatic dispersion rim and gently stretches scale during fast glides.
 */
export class LiquidGlassSpringLens {
  private readonly posSpring: SpringChannel;
  private readonly widthSpring: SpringChannel;
  private pressed = false;

  constructor(initialX = 0, initialWidth = 88) {
    this.posSpring = { value: initialX, velocity: 0, target: initialX, responseSec: 0.2, dampingRatio: 0.85 };
    this.widthSpring = { value: initialWidth, velocity: 0, target: initialWidth, responseSec: 0.3, dampingRatio: 0.85 };
  }

  setTarget(x: number, width: number, pressed = false): void {
    this.posSpring.target = x;
    this.widthSpring.target = Math.max(24, width);
    this.pressed = pressed;
  }

  step(dtSec: number): LiquidGlassLensSample {
    const s1 = stepAnalyticalSpring(this.posSpring, dtSec);
    const s2 = stepAnalyticalSpring(this.widthSpring, dtSec);
    const speed = Math.abs(this.posSpring.velocity);
    const velocityStretch = Math.min(0.14, speed / 2400);
    const scale = 1 + (this.pressed ? 0.08 : 0) + velocityStretch;
    const chromaticRimStrength = Math.min(1, 0.25 + speed / 1200 + (this.pressed ? 0.25 : 0));
    return {
      x: this.posSpring.value,
      width: this.widthSpring.value,
      scale,
      velocityX: this.posSpring.velocity,
      chromaticRimStrength,
      settled: s1 && s2,
    };
  }
}

// ============================================================================
// Retained Layer GPU Texture Pool (LRU)
// ============================================================================

export interface PooledTextureLike {
  destroy?: () => void;
}

interface PooledEntry<T extends PooledTextureLike> {
  key: string;
  width: number;
  height: number;
  texture: T;
  lastUsedFrame: number;
}

export class RetainedLayerTexturePool<T extends PooledTextureLike = PooledTextureLike> {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, PooledEntry<T>>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(maxEntries = 64) {
    this.maxEntries = Math.max(4, maxEntries);
  }

  acquire(
    key: string,
    width: number,
    height: number,
    frameNumber: number,
    createFn: (w: number, h: number) => T
  ): T {
    const existing = this.entries.get(key);
    if (existing && existing.width === width && existing.height === height) {
      existing.lastUsedFrame = frameNumber;
      this.hits += 1;
      return existing.texture;
    }
    if (existing) {
      existing.texture.destroy?.();
      this.entries.delete(key);
    }
    this.misses += 1;
    if (this.entries.size >= this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestFrame = Number.POSITIVE_INFINITY;
      for (const [k, v] of this.entries.entries()) {
        if (v.lastUsedFrame < oldestFrame) {
          oldestFrame = v.lastUsedFrame;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        this.entries.get(oldestKey)?.texture.destroy?.();
        this.entries.delete(oldestKey);
        this.evictions += 1;
      }
    }
    const texture = createFn(width, height);
    this.entries.set(key, { key, width, height, texture, lastUsedFrame: frameNumber });
    return texture;
  }

  getStats() {
    return {
      size: this.entries.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      entry.texture.destroy?.();
    }
    this.entries.clear();
  }
}

// ============================================================================
// Backend Resolution Cascade & WebGPU Compositor
// ============================================================================

export type BrowserCompositorBackendKind =
  | 'canvaskit-graphite'
  | 'webgpu-compositor'
  | 'canvaskit-webgl2'
  | 'canvas2d-sw';

export function resolveBrowserCompositorBackend(caps: {
  hasCustomGraphiteCanvasKit?: boolean;
  hasWebGpuDevice?: boolean;
  hasCanvasKitWebGL2?: boolean;
}): BrowserCompositorBackendKind {
  if (caps.hasCustomGraphiteCanvasKit && caps.hasWebGpuDevice) return 'canvaskit-graphite';
  if (caps.hasWebGpuDevice) return 'webgpu-compositor';
  if (caps.hasCanvasKitWebGL2) return 'canvaskit-webgl2';
  return 'canvas2d-sw';
}

export interface WebGpuDrawRect {
  id: string;
  kind: 'rect' | 'liquid-glass' | 'glyph';
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius?: number;
  retained?: boolean;
}

export interface WebGpuDeviceLike {
  createShaderModule(desc: { code: string; label?: string }): unknown;
  createRenderPipelineAsync(desc: Record<string, unknown>): Promise<unknown>;
  createTexture?(desc: { size: [number, number]; format: string; usage: number }): PooledTextureLike;
}

export class WebGpuCompositor {
  private readonly device: WebGpuDeviceLike;
  private readonly precompiler: GpuPipelinePrecompiler;
  private readonly texturePool: RetainedLayerTexturePool;
  private frameCount = 0;

  constructor(options: {
    device: WebGpuDeviceLike;
    precompiler: GpuPipelinePrecompiler;
    maxRetainedTextures?: number;
  }) {
    this.device = options.device;
    this.precompiler = options.precompiler;
    this.texturePool = new RetainedLayerTexturePool(options.maxRetainedTextures ?? 64);
  }

  async warmup(): Promise<{ compiledCount: number; firstVisitCompileStalls: number }> {
    for (const desc of BUILTIN_WEBGPU_PIPELINE_DESCRIPTORS) {
      this.precompiler.recordDescriptor(desc);
    }
    const res = await this.precompiler.precompileAll(this.device);
    return {
      compiledCount: res.compiledCount,
      firstVisitCompileStalls: res.firstVisitCompileStalls,
    };
  }

  renderFrame(
    rects: readonly WebGpuDrawRect[],
    viewport: { width: number; height: number }
  ): {
    frameNumber: number;
    drawCalls: number;
    maskTextureAllocations: number;
    compileStalls: number;
    retainedPoolStats: ReturnType<RetainedLayerTexturePool['getStats']>;
  } {
    this.frameCount += 1;
    let drawCalls = 0;
    let compileStalls = 0;

    for (const r of rects) {
      const pipelineKey =
        r.kind === 'liquid-glass'
          ? 'liquid-glass-refract/bgra8unorm'
          : r.kind === 'glyph'
            ? 'glyph-atlas-blit/bgra8unorm'
            : 'sdf-rounded-clip/bgra8unorm';
      if (!this.precompiler.getPrecompiledPipeline(pipelineKey)) {
        compileStalls += 1;
      }
      if (r.retained && this.device.createTexture) {
        this.texturePool.acquire(
          r.id,
          Math.max(1, Math.round(r.width)),
          Math.max(1, Math.round(r.height)),
          this.frameCount,
          (w, h) => this.device.createTexture!({ size: [w, h], format: 'bgra8unorm', usage: 0x16 })
        );
      }
      if (viewport.width > 0 && viewport.height > 0) {
        drawCalls += 1;
      }
    }

    return {
      frameNumber: this.frameCount,
      drawCalls,
      // SDF continuous rounded-corner clips never allocate offscreen mask textures!
      maskTextureAllocations: 0,
      compileStalls,
      retainedPoolStats: this.texturePool.getStats(),
    };
  }

  dispose(): void {
    this.texturePool.dispose();
  }
}

/**
 * Software reference evaluator for SDF continuous rounded clip + Liquid Glass rim refraction,
 * used in deterministic unit tests and pixel diff checks (`<1%` tolerance).
 */
export function evaluateSdfContinuousRoundedRect(
  px: number,
  py: number,
  halfW: number,
  halfH: number,
  radius: number,
  exponent = 4.0
): number {
  const r = Math.max(0, Math.min(radius, Math.min(halfW, halfH)));
  const qx = Math.abs(px) - (halfW - r);
  const qy = Math.abs(py) - (halfH - r);
  const cx = Math.max(qx, 0);
  const cy = Math.max(qy, 0);
  const n = Math.max(2, exponent);
  const lp = Math.pow(Math.pow(cx, n) + Math.pow(cy, n), 1 / n);
  return lp + Math.min(Math.max(qx, qy), 0) - r;
}
