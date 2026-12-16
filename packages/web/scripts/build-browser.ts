#!/usr/bin/env bun
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dir, '../../..');
const entry = path.join(repoRoot, 'packages/web/src/browser-runtime.ts');
const outDir = path.join(repoRoot, 'packages/web/public');
const ffiShim = path.join(repoRoot, 'packages/web/src/browser-ffi-shim.ts');
const fsShim = path.join(repoRoot, 'packages/web/src/browser-fs-shim.ts');

const result = await Bun.build({
  entrypoints: [entry],
  outdir: outDir,
  naming: 'openpeach-browser-runtime.js',
  target: 'browser',
  format: 'iife',
  minify: true,
  plugins: [
    {
      name: 'browser-ffi-alias',
      setup(build) {
        build.onResolve({ filter: /^\.\/ffi(\.ts)?$/ }, () => ({
          path: ffiShim,
        }));
        build.onResolve({ filter: /^node:fs$/ }, () => ({
          path: fsShim,
        }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

console.log(
  `Built browser runtime bundle (${result.outputs.map((o) => `${path.basename(o.path)} ${(o.size / 1024).toFixed(1)}KB`).join(', ')})`
);
