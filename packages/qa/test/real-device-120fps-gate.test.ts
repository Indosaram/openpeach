/**
 * OpenPeach QA — Real-Device 120fps / Memory / Linux-Docker Benchmark Gate Harness (Wave 6 / Task 18)
 *
 * Enforces real-device native Skia compositor performance and memory invariants:
 *   - 600-frame live 120Hz benchmark on active GPU backend (macOS Metal / Linux Vulkan|EGL):
 *     * p95 frame time <= 8.33 ms (120fps budget)
 *     * p99 frame time <= 10.0 ms
 *     * peak cacheBytes <= 128 MB (134,217,728 bytes)
 *     * zero memory growth across 600 frames (steady-state cacheBytes delta === 0,
 *       surfaceAllocCount === 1)
 *   - Local CPU-path smoke (`backend: 'cpu'` / `OPENPEACH_COMPOSITOR_BACKEND=cpu`),
 *     explicitly labeled as local CPU-path smoke only (NOT Linux GPU parity).
 *   - Negative / failure-path verification: tightened synthetic budget (1.0 ms) MUST
 *     fail loudly with structured diagnostics instead of silently passing.
 */

import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NativeCompositorSession,
  OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
  OP_COMP_FLAG,
  getNativeCompositorLibraryPath,
  isNativeCompositorAvailable,
  type NativeCompositorBackendName,
} from '../../core/src/compositor-ffi.ts';
import {
  OP_CONTENT,
  OP_FIELD,
  OP_KIND,
  OP_VT,
  encodeCommit,
  type CommitOp,
  type LayerFieldValue,
  type Rgba,
} from '../../core/src/scene-commit-format.ts';

export interface RealDevice120fpsBudget {
  p95MaxMs: number;
  p99MaxMs: number;
  maxCacheBytes: number;
  maxSteadyCacheGrowthBytes: number;
  maxSurfaceAllocCount: number;
}

export const DEFAULT_120FPS_GATE_BUDGET: Readonly<RealDevice120fpsBudget> = Object.freeze({
  p95MaxMs: 8.33,
  p99MaxMs: 10.0,
  maxCacheBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES, // 128 MB = 134,217,728 bytes
  maxSteadyCacheGrowthBytes: 0,
  maxSurfaceAllocCount: 1,
});

export interface RealDevice120fpsMetrics {
  label: string;
  platform: string;
  arch: string;
  backend: NativeCompositorBackendName | string;
  frames: number;
  layers: number;
  viewport: string;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  meanMs: number;
  surfaceAllocCount: number;
  warmupCacheBytes: number;
  finalCacheBytes: number;
  peakCacheBytes: number;
  steadyCacheGrowthBytes: number;
  maxDirtyAreaRatio: number;
  pictureCacheHits: number;
  pictureCacheMisses: number;
}

export interface GateViolation {
  metric: keyof RealDevice120fpsBudget | string;
  actual: number;
  budget: number;
  delta: number;
  message: string;
}

export interface RealDevice120fpsGateReport {
  passed: boolean;
  metrics: RealDevice120fpsMetrics;
  budget: RealDevice120fpsBudget;
  violations: GateViolation[];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function rectFields(
  x: number,
  y: number,
  w: number,
  h: number,
  bg: Rgba,
  extra: LayerFieldValue[] = []
): LayerFieldValue[] {
  return [
    { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, w, h] } },
    { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [x + w * 0.5, y + h * 0.5] } },
    { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: bg } },
    ...extra,
  ];
}

export function evaluate120fpsGate(
  metrics: RealDevice120fpsMetrics,
  budget: RealDevice120fpsBudget = DEFAULT_120FPS_GATE_BUDGET
): RealDevice120fpsGateReport {
  const violations: GateViolation[] = [];

  if (metrics.p95Ms > budget.p95MaxMs) {
    const delta = Number((metrics.p95Ms - budget.p95MaxMs).toFixed(4));
    violations.push({
      metric: 'p95MaxMs',
      actual: metrics.p95Ms,
      budget: budget.p95MaxMs,
      delta,
      message: `p95 frame time ${metrics.p95Ms.toFixed(4)} ms exceeded ${budget.p95MaxMs.toFixed(2)} ms budget (+${delta} ms)`,
    });
  }

  if (metrics.p99Ms > budget.p99MaxMs) {
    const delta = Number((metrics.p99Ms - budget.p99MaxMs).toFixed(4));
    violations.push({
      metric: 'p99MaxMs',
      actual: metrics.p99Ms,
      budget: budget.p99MaxMs,
      delta,
      message: `p99 frame time ${metrics.p99Ms.toFixed(4)} ms exceeded ${budget.p99MaxMs.toFixed(2)} ms budget (+${delta} ms)`,
    });
  }

  if (metrics.peakCacheBytes > budget.maxCacheBytes) {
    const delta = metrics.peakCacheBytes - budget.maxCacheBytes;
    violations.push({
      metric: 'maxCacheBytes',
      actual: metrics.peakCacheBytes,
      budget: budget.maxCacheBytes,
      delta,
      message: `peak cacheBytes ${metrics.peakCacheBytes} exceeded ${budget.maxCacheBytes} byte cap (+${delta} bytes)`,
    });
  }

  if (metrics.steadyCacheGrowthBytes > budget.maxSteadyCacheGrowthBytes) {
    const delta = metrics.steadyCacheGrowthBytes - budget.maxSteadyCacheGrowthBytes;
    violations.push({
      metric: 'maxSteadyCacheGrowthBytes',
      actual: metrics.steadyCacheGrowthBytes,
      budget: budget.maxSteadyCacheGrowthBytes,
      delta,
      message: `steady-state cacheBytes grew by ${metrics.steadyCacheGrowthBytes} bytes (max allowed: ${budget.maxSteadyCacheGrowthBytes})`,
    });
  }

  if (metrics.surfaceAllocCount > budget.maxSurfaceAllocCount) {
    const delta = metrics.surfaceAllocCount - budget.maxSurfaceAllocCount;
    violations.push({
      metric: 'maxSurfaceAllocCount',
      actual: metrics.surfaceAllocCount,
      budget: budget.maxSurfaceAllocCount,
      delta,
      message: `surfaceAllocCount ${metrics.surfaceAllocCount} exceeded ${budget.maxSurfaceAllocCount} (unexpected surface reallocation)`,
    });
  }

  return {
    passed: violations.length === 0,
    metrics,
    budget,
    violations,
  };
}

export function assert120fpsGate(
  metrics: RealDevice120fpsMetrics,
  budget: RealDevice120fpsBudget = DEFAULT_120FPS_GATE_BUDGET
): RealDevice120fpsGateReport {
  const report = evaluate120fpsGate(metrics, budget);
  if (!report.passed) {
    const lines = report.violations.map((v) => `  - [${v.metric}] ${v.message}`).join('\n');
    throw new Error(
      `Real-device 120fps gate FAILED (${metrics.label}, backend=${metrics.backend}, frames=${metrics.frames}):\n${lines}`
    );
  }
  return report;
}

function runCompositorBenchmark(options: {
  label: string;
  backend: 'auto' | 'cpu';
  frames: number;
  layers?: number;
  width?: number;
  height?: number;
}): RealDevice120fpsMetrics {
  const W = options.width ?? 393;
  const H = options.height ?? 852;
  const LAYER_COUNT = options.layers ?? 200;
  const FRAMES = options.frames;
  const WARMUP_FRAME = Math.min(60, Math.floor(FRAMES * 0.1));

  const session = new NativeCompositorSession({
    width: W,
    height: H,
    scale: 1,
    backend: options.backend,
    cacheBudgetBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
  });

  try {
    const ops: CommitOp[] = [
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.06, 0.07, 0.1, 1]) },
    ];

    // Populate 199 child layers arranged in a 10x20 grid
    for (let i = 0; i < LAYER_COUNT - 1; i++) {
      const id = i + 2;
      const col = i % 10;
      const row = Math.floor(i / 10);
      const x = 10 + col * 37;
      const y = 16 + row * 41;
      ops.push(
        { op: 'create', id, kind: OP_KIND.LAYER },
        {
          op: 'setLayer',
          id,
          fields: rectFields(
            x,
            y,
            32,
            34,
            [(col * 0.09) % 1, (row * 0.05) % 1, 0.72, 1],
            [{ field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 6 } }]
          ),
        },
        { op: 'insert', parent: 1, id, index: i }
      );
    }

    session.commitAndRender(encodeCommit({ sequence: 1, ops }), 0.0, OP_COMP_FLAG.NONE);
    const afterInit = session.getStats();

    const frameTimesMs: number[] = [];
    const dirtyRatios: number[] = [];
    let warmupCacheBytes = afterInit.cacheBytes;
    let peakCacheBytes = afterInit.cacheBytes;

    for (let f = 1; f <= FRAMES; f++) {
      const t = f / 120;
      const cx = 196 + Math.sin(t * 6.28318) * 28;
      const cy = 240 + Math.cos(t * 6.28318) * 20;
      const upd = encodeCommit({
        sequence: f + 1,
        ops: [
          {
            op: 'setLayer',
            id: 50,
            fields: [
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [cx, cy] } },
            ],
          },
        ],
      });

      const t0 = performance.now();
      session.commitAndRender(upd, t, OP_COMP_FLAG.NONE);
      const st = session.getStats();
      const elapsed = performance.now() - t0;

      frameTimesMs.push(elapsed);
      dirtyRatios.push(st.dirtyAreaRatio);
      if (st.cacheBytes > peakCacheBytes) {
        peakCacheBytes = st.cacheBytes;
      }
      if (f === WARMUP_FRAME) {
        warmupCacheBytes = st.cacheBytes;
      }
    }

    const finalStats = session.getStats();
    const sorted = [...frameTimesMs].sort((a, b) => a - b);
    const sum = frameTimesMs.reduce((a, b) => a + b, 0);

    return {
      label: options.label,
      platform: os.platform(),
      arch: os.arch(),
      backend: session.backend,
      frames: FRAMES,
      layers: LAYER_COUNT,
      viewport: `${W}x${H}`,
      p50Ms: Number(percentile(sorted, 50).toFixed(4)),
      p95Ms: Number(percentile(sorted, 95).toFixed(4)),
      p99Ms: Number(percentile(sorted, 99).toFixed(4)),
      maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(4)),
      meanMs: Number((sum / Math.max(1, frameTimesMs.length)).toFixed(4)),
      surfaceAllocCount: finalStats.surfaceAllocCount,
      warmupCacheBytes,
      finalCacheBytes: finalStats.cacheBytes,
      peakCacheBytes,
      steadyCacheGrowthBytes: finalStats.cacheBytes - warmupCacheBytes,
      maxDirtyAreaRatio: Number(Math.max(...dirtyRatios).toFixed(6)),
      pictureCacheHits: finalStats.pictureCacheHits - afterInit.pictureCacheHits,
      pictureCacheMisses: finalStats.pictureCacheMisses - afterInit.pictureCacheMisses,
    };
  } finally {
    session.destroy();
  }
}

const telemetryArchive: {
  timestamp: string;
  platform: string;
  arch: string;
  libraryPath: string | null;
  primary600FrameGate?: RealDevice120fpsGateReport;
  cacheCapStress?: {
    budgetBytes: number;
    fedBytes: number;
    peakCacheBytes: number;
    finalCacheBytes: number;
    evictions: number;
    passed: boolean;
  };
  localCpuPathSmokeOnly?: {
    note: string;
    metrics: RealDevice120fpsMetrics;
    passed: boolean;
  };
  negativeBudgetGateCheck?: {
    syntheticBudgetMs: number;
    passed: boolean;
    violationCount: number;
    violations: GateViolation[];
  };
} = {
  timestamp: new Date().toISOString(),
  platform: os.platform(),
  arch: os.arch(),
  libraryPath: null,
};

function maybeArchiveTelemetry(): void {
  const outPath = process.env.OPENPEACH_TASK18_EVIDENCE_PATH;
  if (!outPath) return;
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(telemetryArchive, null, 2) + '\n', 'utf8');
}

const hasNativeCompositor = isNativeCompositorAvailable();

describe('Real-Device 120fps / Memory / Linux-Docker Benchmark Gate Harness (Wave 6 / Task 18)', () => {
  test.skipIf(!hasNativeCompositor)('600-frame live benchmark enforces p95 <= 8.33 ms, p99 <= 10.0 ms, cacheBytes <= 128 MB, and zero steady-state memory growth', () => {
    expect(isNativeCompositorAvailable()).toBe(true);
    telemetryArchive.libraryPath = getNativeCompositorLibraryPath();

    const envP95Override = process.env.OPENPEACH_GATE_MAX_P95_MS
      ? Number(process.env.OPENPEACH_GATE_MAX_P95_MS)
      : undefined;
    const budget: RealDevice120fpsBudget = {
      ...DEFAULT_120FPS_GATE_BUDGET,
      ...(envP95Override !== undefined && Number.isFinite(envP95Override)
        ? { p95MaxMs: envP95Override }
        : {}),
    };

    const metrics = runCompositorBenchmark({
      label:
        os.platform() === 'darwin'
          ? 'macos-metal-600f-120fps-gate'
          : `${os.platform()}-native-600f-120fps-gate`,
      backend: 'auto',
      frames: 600,
      layers: 200,
    });

    if (os.platform() === 'darwin' && process.env.OPENPEACH_COMPOSITOR_BACKEND !== 'cpu') {
      expect(metrics.backend).toBe('metal');
    }

    const report = assert120fpsGate(metrics, budget);
    telemetryArchive.primary600FrameGate = report;

    expect(report.passed).toBe(true);
    expect(metrics.p95Ms).toBeLessThanOrEqual(budget.p95MaxMs);
    expect(metrics.p99Ms).toBeLessThanOrEqual(budget.p99MaxMs);
    expect(metrics.peakCacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);
    expect(metrics.steadyCacheGrowthBytes).toBe(0);
    expect(metrics.surfaceAllocCount).toBe(1);
    expect(metrics.pictureCacheMisses).toBe(0);

    maybeArchiveTelemetry();
  });

  test.skipIf(!hasNativeCompositor)('image cache eviction under 192 MiB load stays strictly <= 128 MB cap', () => {
    const IMG_W = 1024;
    const IMG_H = 1024;
    const BYTES_PER_IMAGE = IMG_W * IMG_H * 4; // 4 MiB
    const IMAGE_COUNT = 48; // 192 MiB > 128 MiB cap

    const session = new NativeCompositorSession({
      width: 256,
      height: 256,
      scale: 1,
      cacheBudgetBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
    });
    const scratch = new Uint8Array(BYTES_PER_IMAGE);
    let peakCacheBytes = 0;

    try {
      session.commitAndRender(
        encodeCommit({
          sequence: 1,
          ops: [
            { op: 'create', id: 1, kind: OP_KIND.ROOT },
            { op: 'setLayer', id: 1, fields: rectFields(0, 0, 256, 256, [0, 0, 0, 1]) },
            { op: 'create', id: 2, kind: OP_KIND.IMAGE },
            { op: 'setLayer', id: 2, fields: rectFields(0, 0, 256, 256, [0, 0, 0, 0]) },
            { op: 'insert', parent: 1, id: 2, index: 0 },
          ],
        }),
        0
      );

      for (let i = 1; i <= IMAGE_COUNT; i++) {
        scratch[0] = (i * 29) & 0xff;
        scratch[1] = (i * 61) & 0xff;
        scratch[2] = (i * 97) & 0xff;
        scratch[3] = 255;
        session.registerImageRgba(i, IMG_W, IMG_H, scratch);

        const st = session.getStats();
        if (st.cacheBytes > peakCacheBytes) peakCacheBytes = st.cacheBytes;
        expect(st.cacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);

        if (i % 8 === 0) {
          session.commitAndRender(
            encodeCommit({
              sequence: i + 1,
              ops: [
                {
                  op: 'setContent',
                  id: 2,
                  content: {
                    kind: OP_CONTENT.IMAGE,
                    imageId: i,
                    renderingMode: 0,
                    tint: [0, 0, 0, 0],
                  },
                },
              ],
            }),
            i / 120
          );
        }
      }

      const finalStats = session.getStats();
      telemetryArchive.cacheCapStress = {
        budgetBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
        fedBytes: IMAGE_COUNT * BYTES_PER_IMAGE,
        peakCacheBytes,
        finalCacheBytes: finalStats.cacheBytes,
        evictions: finalStats.cacheEvictions,
        passed: peakCacheBytes <= OP_COMP_DEFAULT_CACHE_BUDGET_BYTES && finalStats.cacheEvictions > 0,
      };

      expect(peakCacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);
      expect(finalStats.cacheEvictions).toBeGreaterThan(0);
    } finally {
      session.destroy();
      maybeArchiveTelemetry();
    }
  });

  test.skipIf(!hasNativeCompositor)('local CPU-path smoke only (OPENPEACH_COMPOSITOR_BACKEND=cpu — NOT Linux GPU parity)', () => {
    const metrics = runCompositorBenchmark({
      label: 'local-cpu-path-smoke-only',
      backend: 'cpu',
      frames: 120,
      layers: 100,
      width: 393,
      height: 852,
    });

    expect(metrics.backend).toBe('cpu');
    expect(metrics.surfaceAllocCount).toBe(1);
    expect(metrics.peakCacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);
    expect(metrics.steadyCacheGrowthBytes).toBe(0);

    telemetryArchive.localCpuPathSmokeOnly = {
      note: 'Local CPU-path smoke only (OPENPEACH_COMPOSITOR_BACKEND=cpu); real Linux verification requires scripts/verify-linux-compositor.sh on Linux or Linux Docker.',
      metrics,
      passed:
        metrics.backend === 'cpu' &&
        metrics.surfaceAllocCount === 1 &&
        metrics.peakCacheBytes <= OP_COMP_DEFAULT_CACHE_BUDGET_BYTES &&
        metrics.steadyCacheGrowthBytes === 0,
    };

    maybeArchiveTelemetry();
  });

  test.skipIf(!hasNativeCompositor)('CPU 3x stress profile: 500-layer Liquid Glass (sigma=24) scroll & 2,000-layer viewport-culled dirty update', () => {
    const W = 393;
    const H = 852;
    const SCALE = 3;

    // 1. 500-layer scroll under Liquid Glass (sigma=24) at 3x (1179x2556) on CPU
    const glassSess = new NativeCompositorSession({
      width: W * SCALE,
      height: H * SCALE,
      scale: SCALE,
      backend: 'cpu',
      cacheBudgetBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
    });
    const glassFullSess = new NativeCompositorSession({
      width: W * SCALE,
      height: H * SCALE,
      scale: SCALE,
      backend: 'cpu',
      cacheBudgetBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
    });

    try {
      const GLASS_ID = 999999;
      const initOps: CommitOp[] = [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.06, 0.07, 0.1, 1]) },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        {
          op: 'setLayer',
          id: 2,
          fields: [
            { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, W, H] } },
            { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [W * 0.5, H * 0.5] } },
            { field: OP_FIELD.MASKS_TO_BOUNDS.id, value: { type: OP_VT.U32, value: 1 } },
          ],
        },
        { op: 'insert', parent: 1, id: 2, index: 0 },
      ];
      for (let i = 0; i < 497; i++) {
        const id = i + 10;
        initOps.push(
          { op: 'create', id, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id,
            fields: rectFields(
              16,
              12 + i * 76,
              W - 32,
              64,
              [(((i * 37) % 100) / 100) * 0.6 + 0.15, (((i * 53) % 100) / 100) * 0.5 + 0.2, 0.72, 1],
              [{ field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 12 } }]
            ),
          },
          { op: 'insert', parent: 2, id, index: i }
        );
      }
      initOps.push(
        { op: 'create', id: GLASS_ID, kind: OP_KIND.LAYER },
        {
          op: 'setLayer',
          id: GLASS_ID,
          fields: rectFields(16, 48, W - 32, 96, [0, 0, 0, 0], [
            { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 20 } },
          ]),
        },
        { op: 'insert', parent: 1, id: GLASS_ID, index: 1 }
      );

      const initBuf = encodeCommit({ sequence: 1, ops: initOps });
      glassSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.NONE);
      glassFullSess.commitAndRender(initBuf, 0.0, OP_COMP_FLAG.FORCE_FULL_REPAINT);
      glassSess.setLayerBackdropBlur(GLASS_ID, 24.0, [1.0, 1.0, 1.0, 0.22]);
      glassFullSess.setLayerBackdropBlur(GLASS_ID, 24.0, [1.0, 1.0, 1.0, 0.22]);

      const glassTimes: number[] = [];
      for (let f = 1; f <= 30; f++) {
        const scrollBuf = encodeCommit({
          sequence: f + 1,
          ops: [
            {
              op: 'setLayer',
              id: 2,
              fields: [{ field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, f * 8, W, H] } }],
            },
          ],
        });
        const t0 = performance.now();
        glassSess.commitAndRender(scrollBuf, f / 120, OP_COMP_FLAG.NONE);
        glassTimes.push(performance.now() - t0);
        if (f === 30) {
          glassFullSess.commitAndRender(scrollBuf, f / 120, OP_COMP_FLAG.FORCE_FULL_REPAINT);
        }
      }

      // 0.0% pixel diff between dirty-rect repaint and full repaint on downsampled CPU blur
      const pxDirty = glassSess.readPixels().slice();
      const pxFull = glassFullSess.readPixels().slice();
      let diffBytes = 0;
      for (let i = 0; i < pxDirty.length; i++) {
        if (pxDirty[i] !== pxFull[i]) diffBytes++;
      }
      expect(diffBytes).toBe(0);

      const glassSorted = [...glassTimes].sort((a, b) => a - b);
      const glassP95 = percentile(glassSorted, 95);
      expect(glassP95).toBeLessThanOrEqual(12.0);
    } finally {
      glassSess.destroy();
      glassFullSess.destroy();
    }

    // 2. 2,000-layer 1-layer dirty update at 3x (1179x2556) on CPU (viewport-culled O(visible))
    const largeSess = new NativeCompositorSession({
      width: W * SCALE,
      height: H * SCALE,
      scale: SCALE,
      backend: 'cpu',
      cacheBudgetBytes: OP_COMP_DEFAULT_CACHE_BUDGET_BYTES,
    });
    try {
      const ops: CommitOp[] = [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0.06, 0.07, 0.1, 1]) },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        {
          op: 'setLayer',
          id: 2,
          fields: [
            { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, W, H] } },
            { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [W * 0.5, H * 0.5] } },
            { field: OP_FIELD.MASKS_TO_BOUNDS.id, value: { type: OP_VT.U32, value: 1 } },
          ],
        },
        { op: 'insert', parent: 1, id: 2, index: 0 },
      ];
      for (let i = 0; i < 1998; i++) {
        const id = i + 10;
        ops.push(
          { op: 'create', id, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id,
            fields: rectFields(
              16,
              12 + i * 76,
              W - 32,
              64,
              [0.2, 0.45, 0.72, 1],
              [{ field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 12 } }]
            ),
          },
          { op: 'insert', parent: 2, id, index: i }
        );
      }
      largeSess.commitAndRender(encodeCommit({ sequence: 1, ops }), 0.0, OP_COMP_FLAG.NONE);
      const afterInit = largeSess.getStats();

      const dirtyTimes: number[] = [];
      let maxDirtyRatio = 0;
      for (let f = 1; f <= 60; f++) {
        const dy = Math.sin((f / 120) * 6.28318) * 14;
        const upd = encodeCommit({
          sequence: f + 1,
          ops: [
            {
              op: 'setLayer',
              id: 12,
              fields: [
                { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [W * 0.5, 12 + 2 * 76 + 32 + dy] } },
              ],
            },
          ],
        });
        const t0 = performance.now();
        largeSess.commitAndRender(upd, f / 120, OP_COMP_FLAG.NONE);
        dirtyTimes.push(performance.now() - t0);
        maxDirtyRatio = Math.max(maxDirtyRatio, largeSess.getStats().dirtyAreaRatio);
      }

      const endStats = largeSess.getStats();
      const sorted = [...dirtyTimes].sort((a, b) => a - b);
      expect(percentile(sorted, 95)).toBeLessThanOrEqual(2.0);
      expect(maxDirtyRatio).toBeLessThan(0.25);
      expect(endStats.pictureCacheMisses - afterInit.pictureCacheMisses).toBe(0);
      expect(endStats.cacheBytes).toBeLessThanOrEqual(OP_COMP_DEFAULT_CACHE_BUDGET_BYTES);
    } finally {
      largeSess.destroy();
    }
  });

  test('Failure/Edge path: tightened synthetic budget (1.0 ms) fails loudly with structured diagnostics', () => {
    const syntheticSlowMetrics: RealDevice120fpsMetrics = {
      label: 'synthetic-tight-budget-negative-check',
      platform: os.platform(),
      arch: os.arch(),
      backend: 'metal',
      frames: 600,
      layers: 200,
      viewport: '393x852',
      p50Ms: 1.42,
      p95Ms: 2.35,
      p99Ms: 3.1,
      maxMs: 4.05,
      meanMs: 1.58,
      surfaceAllocCount: 1,
      warmupCacheBytes: 1_048_576,
      finalCacheBytes: 1_048_576,
      peakCacheBytes: 1_048_576,
      steadyCacheGrowthBytes: 0,
      maxDirtyAreaRatio: 0.04,
      pictureCacheHits: 119_400,
      pictureCacheMisses: 0,
    };

    const tightenedBudget: RealDevice120fpsBudget = {
      ...DEFAULT_120FPS_GATE_BUDGET,
      p95MaxMs: 1.0,
      p99MaxMs: 1.0,
    };

    const report = evaluate120fpsGate(syntheticSlowMetrics, tightenedBudget);
    expect(report.passed).toBe(false);
    expect(report.violations.length).toBe(2);
    expect(report.violations[0]!.metric).toBe('p95MaxMs');
    expect(report.violations[0]!.actual).toBe(2.35);
    expect(report.violations[0]!.budget).toBe(1.0);
    expect(report.violations[0]!.delta).toBeCloseTo(1.35, 3);
    expect(report.violations[1]!.metric).toBe('p99MaxMs');

    let caughtError: Error | null = null;
    try {
      assert120fpsGate(syntheticSlowMetrics, tightenedBudget);
    } catch (err) {
      caughtError = err as Error;
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError!.message).toContain('Real-device 120fps gate FAILED');
    expect(caughtError!.message).toContain('[p95MaxMs]');
    expect(caughtError!.message).toContain('1.00 ms budget');

    telemetryArchive.negativeBudgetGateCheck = {
      syntheticBudgetMs: 1.0,
      passed: report.passed,
      violationCount: report.violations.length,
      violations: report.violations,
    };

    maybeArchiveTelemetry();
  });
});
