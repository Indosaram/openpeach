import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_WEBGPU_PIPELINE_DESCRIPTORS,
  LIQUID_GLASS_REFRACT_WGSL,
  LiquidGlassSpringLens,
  RetainedLayerTexturePool,
  SDF_ROUNDED_CLIP_WGSL,
  WebGpuCompositor,
  evaluateSdfContinuousRoundedRect,
  resolveBrowserCompositorBackend,
  type WebGpuDeviceLike,
} from '../src/webgpu-compositor.ts';
import { GpuPipelinePrecompiler } from '../src/pipeline-precompiler.ts';
import {
  AppStartupSplitRuntime,
  splitWasmModuleByStartupProfile,
} from '../../core/src/split-sdk-pack.ts';
import { checkGraphiteCanvasKitStatus } from '../../../scripts/build-canvaskit-graphite.ts';

function makeMockGpuDevice(): WebGpuDeviceLike & { compiledLabels: string[]; createdTextures: number; destroyedTextures: number } {
  const state = {
    compiledLabels: [] as string[],
    createdTextures: 0,
    destroyedTextures: 0,
    createShaderModule(desc: { code: string; label?: string }) {
      return { code: desc.code, label: desc.label };
    },
    async createRenderPipelineAsync(desc: Record<string, unknown>) {
      state.compiledLabels.push(String(desc.label ?? 'unnamed'));
      return { label: desc.label };
    },
    createTexture() {
      state.createdTextures += 1;
      return {
        destroy() {
          state.destroyedTextures += 1;
        },
      };
    },
  };
  return state;
}

describe('Epic 3.1: WebGPU Compositor, Liquid Glass 2-Spring Lens, Pipeline Precompilation & Startup Split', () => {
  test('WebGPU compositor precompiles all WGSL pipelines with 0 first-visit compile stalls and 0 mask texture allocations', async () => {
    expect(SDF_ROUNDED_CLIP_WGSL).toContain('sdfContinuousRoundedRect');
    expect(LIQUID_GLASS_REFRACT_WGSL).toContain('chromaticOffset');
    expect(LIQUID_GLASS_REFRACT_WGSL).toContain('band4');

    const device = makeMockGpuDevice();
    const precompiler = new GpuPipelinePrecompiler();
    const compositor = new WebGpuCompositor({ device, precompiler, maxRetainedTextures: 4 });

    const warmup = await compositor.warmup();
    expect(warmup.compiledCount).toBe(BUILTIN_WEBGPU_PIPELINE_DESCRIPTORS.length);
    expect(warmup.firstVisitCompileStalls).toBe(0);

    // Export + reload manifest onto a fresh precompiler using helper worker fan-out
    const manifest = precompiler.exportManifest();
    expect(manifest.pipelines).toHaveLength(3);

    const safariPrecompiler = new GpuPipelinePrecompiler();
    safariPrecompiler.loadManifest(manifest);
    const workerRes = await safariPrecompiler.precompileAll(device, {
      helperWorkerCompile: async (descs) => new Map(descs.map((d) => [d.key, { workerBuilt: true }])),
    });
    expect(workerRes.usedHelperWorkers).toBe(true);
    expect(workerRes.compiledCount).toBe(3);
    expect(workerRes.firstVisitCompileStalls).toBe(0);

    // Render frame: 0 compile stalls, 0 mask texture allocations, retained layer reuse
    const f1 = compositor.renderFrame(
      [
        { id: 'card-1', kind: 'rect', x: 16, y: 80, width: 360, height: 120, cornerRadius: 20, retained: true },
        { id: 'tab-lens', kind: 'liquid-glass', x: 24, y: 780, width: 110, height: 52, cornerRadius: 26 },
        { id: 'title-glyphs', kind: 'glyph', x: 24, y: 92, width: 200, height: 24 },
      ],
      { width: 393, height: 852 }
    );
    expect(f1.drawCalls).toBe(3);
    expect(f1.compileStalls).toBe(0);
    expect(f1.maskTextureAllocations).toBe(0);
    expect(f1.retainedPoolStats.misses).toBe(1);

    const f2 = compositor.renderFrame(
      [{ id: 'card-1', kind: 'rect', x: 16, y: 80, width: 360, height: 120, cornerRadius: 20, retained: true }],
      { width: 393, height: 852 }
    );
    expect(f2.retainedPoolStats.hits).toBe(1);

    compositor.dispose();
    expect(device.destroyedTextures).toBe(1);
  });

  test('LiquidGlassSpringLens converges with 2-spring physics & SDF continuous rounded clip evaluates sub-pixel accurately', () => {
    const lens = new LiquidGlassSpringLens(16, 88);
    lens.setTarget(220, 124, true);

    const mid = lens.step(0.05);
    expect(mid.x).toBeGreaterThan(16);
    expect(mid.x).toBeLessThan(220);
    expect(mid.scale).toBeGreaterThan(1.08); // pressed + velocity stretch
    expect(mid.chromaticRimStrength).toBeGreaterThan(0.5);

    let last = mid;
    for (let i = 0; i < 60; i++) {
      last = lens.step(1 / 60);
    }
    expect(last.settled).toBe(true);
    expect(last.x).toBeCloseTo(220, 2);
    expect(last.width).toBeCloseTo(124, 2);

    // Center of rounded rect is inside (< 0), outer corner beyond radius is outside (> 0)
    expect(evaluateSdfContinuousRoundedRect(0, 0, 50, 25, 12)).toBeLessThan(0);
    expect(evaluateSdfContinuousRoundedRect(49, 24, 50, 25, 12)).toBeGreaterThan(0);

    // Backend resolution cascade priority
    expect(
      resolveBrowserCompositorBackend({ hasCustomGraphiteCanvasKit: true, hasWebGpuDevice: true, hasCanvasKitWebGL2: true })
    ).toBe('canvaskit-graphite');
    expect(
      resolveBrowserCompositorBackend({ hasCustomGraphiteCanvasKit: false, hasWebGpuDevice: true, hasCanvasKitWebGL2: true })
    ).toBe('webgpu-compositor');
    expect(
      resolveBrowserCompositorBackend({ hasWebGpuDevice: false, hasCanvasKitWebGL2: true })
    ).toBe('canvaskit-webgl2');
    expect(resolveBrowserCompositorBackend({})).toBe('canvas2d-sw');
  });

  test('AppStartupSplitRuntime cuts cold-start payload via startup/deferred split and fills table slots lazily', async () => {
    const bundle = splitWasmModuleByStartupProfile([
      { name: 'app_main_boot', bodyBytes: 12000, calledDuringFirstPaint: true },
      { name: 'home_screen_render', bodyBytes: 18000, calledDuringFirstPaint: true },
      { name: 'settings_screen_render', bodyBytes: 42000, calledDuringFirstPaint: false },
      { name: 'pdf_export_engine', bodyBytes: 98000, calledDuringFirstPaint: false },
    ]);

    expect(bundle.manifest.startupFunctions).toEqual(['app_main_boot', 'home_screen_render']);
    expect(bundle.manifest.deferredFunctions).toHaveLength(2);
    expect(bundle.manifest.coldStartSavingsPct).toBeGreaterThan(80);

    const runtime = new AppStartupSplitRuntime(bundle);
    const startup = await runtime.instantiateStartup();
    expect(startup.validWasm).toBe(true);
    expect(runtime.getState().deferredInstantiated).toBe(false);

    // Invoking deferred slot triggers lazy instantiation cleanly
    const res = await runtime.invokeDeferredSlot(1, ['doc-1'], {
      pdf_export_engine: (id: unknown) => `exported:${String(id)}`,
    });
    expect(res).toBe('exported:doc-1');
    expect(runtime.getState().deferredInstantiated).toBe(true);
    expect(runtime.getState().filledDeferredSlots).toBe(2);

    // Graphite CanvasKit cache builder script reports valid GN flags
    const graphiteStatus = checkGraphiteCanvasKitStatus();
    expect(graphiteStatus.gnArgs).toContain('skia_enable_graphite=true');
    expect(graphiteStatus.gnArgs).toContain('skia_use_webgpu=true');
  });
});
