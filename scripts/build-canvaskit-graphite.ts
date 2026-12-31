#!/usr/bin/env bun
/**
 * On-demand Skia Graphite + WebGPU CanvasKit Builder (`scripts/build-canvaskit-graphite.ts`)
 *
 * Builds or checks a custom WebGPU/Graphite CanvasKit Wasm artifact into
 * `.openpeach-cache/canvaskit-graphite/` (never into the base npm tarball,
 * preserving the <= 3.6 MiB CLI package budget).
 *
 * Usage:
 *   bun scripts/build-canvaskit-graphite.ts --check
 *   bun scripts/build-canvaskit-graphite.ts --print-gn-args
 *   bun scripts/build-canvaskit-graphite.ts --build [--skia-src <path>]
 */

import fs from 'node:fs';
import path from 'node:path';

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

export interface GraphiteCanvasKitStatus {
  cacheDir: string;
  wasmPath: string;
  jsPath: string;
  installed: boolean;
  emccAvailable: boolean;
  gnArgs: readonly string[];
}

export function checkGraphiteCanvasKitStatus(
  cacheDir = GRAPHITE_CANVASKIT_CACHE_DIR
): GraphiteCanvasKitStatus {
  const wasmPath = path.join(cacheDir, 'canvaskit-graphite.wasm');
  const jsPath = path.join(cacheDir, 'canvaskit-graphite.js');
  const installed = fs.existsSync(wasmPath) && fs.existsSync(jsPath);
  const emccAvailable = Boolean(Bun.which('emcc'));
  return {
    cacheDir,
    wasmPath,
    jsPath,
    installed,
    emccAvailable,
    gnArgs: GRAPHITE_CANVASKIT_GN_ARGS,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.includes('--print-gn-args')) {
    console.log(GRAPHITE_CANVASKIT_GN_ARGS.join(' '));
    process.exit(0);
  }
  const status = checkGraphiteCanvasKitStatus();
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
    const skiaSrc = skiaIdx >= 0 && args[skiaIdx + 1] ? path.resolve(args[skiaIdx + 1]!) : path.resolve('.cache/skia-src');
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
    process.exit(proc.exitCode);
  }
}
