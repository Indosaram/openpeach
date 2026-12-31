#!/usr/bin/env bun
/**
 * Builds the single-package OpenPeach CLI (`dist/cli.js` + linked sourcemap)
 * and refreshes the browser runtime bundles:
 *   - `packages/web/public/openpeach-browser-runtime.js` (full combined runtime)
 *   - `packages/web/public/openpeach-browser-runtime-rn.js` (RN/Expo split runtime)
 *   - `packages/web/public/openpeach-browser-runtime-swiftui.js` (SwiftUI split runtime)
 */

import fs from 'node:fs';
import path from 'node:path';
import { createBrowserRuntimeSplitPlugin } from '../packages/cli/src/commands/build.ts';

const repoRoot = path.resolve(import.meta.dir, '..');
const cliEntry = path.join(repoRoot, 'packages/cli/src/cli.ts');
const distDir = path.join(repoRoot, 'dist');
const browserEntry = path.join(repoRoot, 'packages/web/src/browser-runtime.ts');
const webPublicDir = path.join(repoRoot, 'packages/web/public');

const cliArgs = process.argv.slice(2);
const wantSourcemap =
  cliArgs.includes('--sourcemap') ||
  process.env.OPENPEACH_SOURCEMAP === '1' ||
  (!cliArgs.includes('--no-sourcemap') && process.env.OPENPEACH_SOURCEMAP !== '0');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

const cliBuild = await Bun.build({
  entrypoints: [cliEntry],
  target: 'bun',
  outdir: distDir,
  minify: true,
  sourcemap: wantSourcemap ? 'linked' : 'none',
  external: ['canvaskit-wasm', 'react', 'react-reconciler'],
});

if (!cliBuild.success) {
  console.error('Failed to build OpenPeach CLI:');
  for (const log of cliBuild.logs) {
    console.error(log);
  }
  process.exit(1);
}

const cliOutPath = path.join(distDir, 'cli.js');
if (!fs.existsSync(cliOutPath)) {
  console.error(`Expected CLI bundle at ${cliOutPath} but it was not emitted.`);
  process.exit(1);
}

const rawCli = fs.readFileSync(cliOutPath, 'utf8');
if (!rawCli.startsWith('#!/usr/bin/env bun')) {
  fs.writeFileSync(cliOutPath, `#!/usr/bin/env bun\n${rawCli}`, 'utf8');
}
fs.chmodSync(cliOutPath, 0o755);

// Strip duplicated raw TypeScript `sourcesContent` from the linked CLI sourcemap while
// keeping `sources`, `names`, and VLQ `mappings` intact for stack-trace symbolication.
const cliMapPath = path.join(distDir, 'cli.js.map');
if (!wantSourcemap) {
  fs.rmSync(cliMapPath, { force: true });
} else if (fs.existsSync(cliMapPath)) {
  try {
    const parsedMap = JSON.parse(fs.readFileSync(cliMapPath, 'utf8')) as Record<string, unknown>;
    if ('sourcesContent' in parsedMap) {
      delete parsedMap.sourcesContent;
      fs.writeFileSync(cliMapPath, JSON.stringify(parsedMap), 'utf8');
    }
  } catch {
    // Keep original sourcemap if malformed
  }
}

const runtimeTargets: Array<{ mode: 'full' | 'rn' | 'swiftui'; filename: string }> = [
  { mode: 'full', filename: 'openpeach-browser-runtime.js' },
  { mode: 'rn', filename: 'openpeach-browser-runtime-rn.js' },
  { mode: 'swiftui', filename: 'openpeach-browser-runtime-swiftui.js' },
];

const builtSizes: string[] = [];

for (const target of runtimeTargets) {
  const browserBuild = await Bun.build({
    entrypoints: [browserEntry],
    outdir: webPublicDir,
    naming: target.filename,
    target: 'browser',
    format: 'iife',
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.url': '""',
      'import.meta.dir': '"."',
    },
    plugins: [createBrowserRuntimeSplitPlugin(target.mode, repoRoot)],
  });

  if (!browserBuild.success) {
    console.error(`Failed to build OpenPeach browser runtime (${target.mode}):`);
    for (const log of browserBuild.logs) {
      console.error(log);
    }
    process.exit(1);
  }

  const outPath = path.join(webPublicDir, target.filename);
  const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(1);
  builtSizes.push(`packages/web/public/${target.filename} (${sizeKb}KB)`);
}

const cliSizeKb = (fs.statSync(cliOutPath).size / 1024).toFixed(1);
console.log(
  `Built OpenPeach distribution: dist/cli.js (${cliSizeKb}KB), ${builtSizes.join(', ')}`
);
