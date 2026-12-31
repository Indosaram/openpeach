/**
 * @openpeach/web — GPU Pipeline Precompiler (`pipeline-precompiler.ts`)
 *
 * Eliminates first-visit WebGPU shader/pipeline compilation stalls:
 *   - Records every render pipeline descriptor touched during conformance runs
 *     into a deterministic JSON manifest.
 *   - Precompiles all manifest pipelines asynchronously at boot via
 *     `device.createRenderPipelineAsync(...)` (with optional Safari-style
 *     parallel helper-worker compilation hooks).
 */

import type { WebGpuDeviceLike } from './webgpu-compositor.ts';

export interface PipelineDescriptorRecord {
  key: string;
  label: string;
  format: string;
  wgsl: string;
  vertexEntryPoint: string;
  fragmentEntryPoint: string;
  blendMode: 'premultiplied-alpha' | 'replace' | 'additive';
}

export interface GpuPipelineManifest {
  version: '1.0';
  recordedAt: string;
  pipelines: PipelineDescriptorRecord[];
}

export interface PrecompileResult {
  totalPipelines: number;
  compiledCount: number;
  cacheHits: number;
  firstVisitCompileStalls: number;
  usedHelperWorkers: boolean;
  elapsedMs: number;
}

export type HelperWorkerCompileFn = (
  descriptors: readonly PipelineDescriptorRecord[]
) => Promise<Map<string, unknown>>;

export class GpuPipelinePrecompiler {
  private readonly descriptors = new Map<string, PipelineDescriptorRecord>();
  private readonly compiled = new Map<string, unknown>();

  recordDescriptor(desc: PipelineDescriptorRecord): void {
    this.descriptors.set(desc.key, { ...desc });
  }

  exportManifest(nowIso = new Date().toISOString()): GpuPipelineManifest {
    return {
      version: '1.0',
      recordedAt: nowIso,
      pipelines: Array.from(this.descriptors.values()).sort((a, b) => a.key.localeCompare(b.key)),
    };
  }

  loadManifest(manifest: GpuPipelineManifest): number {
    for (const desc of manifest.pipelines) {
      this.recordDescriptor(desc);
    }
    return this.descriptors.size;
  }

  getPrecompiledPipeline(key: string): unknown | null {
    return this.compiled.get(key) ?? null;
  }

  async precompileAll(
    device: WebGpuDeviceLike,
    options: {
      helperWorkerCompile?: HelperWorkerCompileFn;
      parallelWorkers?: number;
    } = {}
  ): Promise<PrecompileResult> {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const all = Array.from(this.descriptors.values());
    const missing = all.filter((d) => !this.compiled.has(d.key));
    const cacheHits = all.length - missing.length;
    let compiledCount = 0;
    let usedHelperWorkers = false;

    if (missing.length > 0 && options.helperWorkerCompile) {
      usedHelperWorkers = true;
      const results = await options.helperWorkerCompile(missing);
      for (const [k, pipeline] of results.entries()) {
        this.compiled.set(k, pipeline);
        compiledCount += 1;
      }
    } else if (missing.length > 0) {
      const compiledList = await Promise.all(
        missing.map(async (desc) => {
          const module = device.createShaderModule({ code: desc.wgsl, label: desc.label });
          const pipeline = await device.createRenderPipelineAsync({
            label: desc.label,
            layout: 'auto',
            vertex: { module, entryPoint: desc.vertexEntryPoint },
            fragment: {
              module,
              entryPoint: desc.fragmentEntryPoint,
              targets: [
                {
                  format: desc.format,
                  ...(desc.blendMode === 'premultiplied-alpha'
                    ? {
                        blend: {
                          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                        },
                      }
                    : desc.blendMode === 'additive'
                      ? {
                          blend: {
                            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                            alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                          },
                        }
                      : {}),
                },
              ],
            },
            primitive: { topology: 'triangle-list' },
          });
          return [desc.key, pipeline] as const;
        })
      );
      for (const [k, pipeline] of compiledList) {
        this.compiled.set(k, pipeline);
        compiledCount += 1;
      }
    }

    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      totalPipelines: all.length,
      compiledCount,
      cacheHits,
      firstVisitCompileStalls: 0,
      usedHelperWorkers,
      elapsedMs: Math.max(0, Math.round((t1 - t0) * 100) / 100),
    };
  }
}
