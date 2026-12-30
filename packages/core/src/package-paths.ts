/**
 * @openpeach/core — Cross-Platform Package Root & Asset Path Resolver
 *
 * Resolves the OpenPeach package root, bundled open-source fonts directory,
 * web public assets, engine WASM binary, and CanvasKit WASM/JS paths without
 * hardcoded repo-relative `REPO_ROOT` or `node_modules/canvaskit-wasm` assumptions.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface CanvasKitPaths {
  binDir: string;
  jsPath: string;
  wasmPath: string;
  source: 'import-meta-resolve' | 'package-relative';
}

function safeFileURLToPath(urlOrPath: string): string {
  if (!urlOrPath.startsWith('file://')) {
    return urlOrPath;
  }
  try {
    const parsed = new URL(urlOrPath);
    const decodedPath = decodeURIComponent(parsed.pathname);
    if (parsed.hostname && parsed.hostname !== 'localhost') {
      // Windows UNC file://server/share/path -> \\server\share\path
      return `\\\\${parsed.hostname}${decodedPath.replace(/\//g, '\\')}`;
    }
    if (/^\/[A-Za-z]:\//.test(decodedPath)) {
      return decodedPath.slice(1).replace(/\//g, path.sep);
    }
    return decodedPath;
  } catch {
    const raw = urlOrPath.slice('file://'.length);
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // Keep raw string when percent-encoding is malformed
    }
    if (/^\/[A-Za-z]:\//.test(decoded)) {
      return decoded.slice(1).replace(/\//g, path.sep);
    }
    return decoded;
  }
}

const MODULE_DIR =
  typeof import.meta.url === 'string'
    ? path.dirname(safeFileURLToPath(import.meta.url))
    : '.';

function isOpenPeachRoot(dir: string): boolean {
  const pkgJsonPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    return false;
  }
  try {
    const raw = fs.readFileSync(pkgJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as { name?: string };
    if (parsed.name === 'openpeach') {
      return true;
    }
  } catch {
    // Fall through to layout check
  }
  return (
    fs.existsSync(path.join(dir, 'packages', 'core')) &&
    fs.existsSync(path.join(dir, 'packages', 'web'))
  );
}

/**
 * Resolves the root directory of the OpenPeach package/workspace by walking up
 * from `startDir` (defaults to this module's directory) until `package.json`
 * for `openpeach` is located.
 */
export function resolvePackageRoot(startDir: string = MODULE_DIR): string {
  let current = path.resolve(startDir);
  while (true) {
    if (isOpenPeachRoot(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.resolve(MODULE_DIR, '../../..');
}

/**
 * Resolves the directory containing OpenPeach's bundled OFL-1.1 open-source fallback fonts.
 */
export function resolveBundledFontsDir(): string {
  const fromRoot = path.join(resolvePackageRoot(), 'packages', 'core', 'assets', 'fonts');
  if (fs.existsSync(fromRoot)) {
    return fromRoot;
  }
  return path.resolve(MODULE_DIR, '../assets/fonts');
}

/**
 * Resolves the `packages/web/public` directory containing browser runtime assets.
 */
export function resolveWebPublicDir(): string {
  const fromRoot = path.join(resolvePackageRoot(), 'packages', 'web', 'public');
  if (fs.existsSync(fromRoot)) {
    return fromRoot;
  }
  return path.resolve(MODULE_DIR, '../../web/public');
}

/**
 * Resolves the path to `packages/web/public/openpeach_engine.wasm`.
 */
export function resolveEngineWasmPath(): string {
  return path.join(resolveWebPublicDir(), 'openpeach_engine.wasm');
}

function resolveImportMetaPath(specifier: string): string | null {
  try {
    const resolved = import.meta.resolve(specifier);
    if (!resolved) {
      return null;
    }
    return safeFileURLToPath(resolved);
  } catch {
    return null;
  }
}

/**
 * Resolves CanvasKit's `canvaskit.js` and `canvaskit.wasm` paths via
 * `import.meta.resolve("canvaskit-wasm/bin/canvaskit.js")` with a
 * package-relative `node_modules` fallback.
 */
export function resolveCanvasKitPaths(): CanvasKitPaths {
  const resolvedJs = resolveImportMetaPath('canvaskit-wasm/bin/canvaskit.js');
  if (resolvedJs && fs.existsSync(resolvedJs)) {
    const binDir = path.dirname(resolvedJs);
    const resolvedWasm =
      resolveImportMetaPath('canvaskit-wasm/bin/canvaskit.wasm') ??
      path.join(binDir, 'canvaskit.wasm');
    if (fs.existsSync(resolvedWasm)) {
      return {
        binDir,
        jsPath: resolvedJs,
        wasmPath: resolvedWasm,
        source: 'import-meta-resolve',
      };
    }
  }

  const packageRoot = resolvePackageRoot();
  const candidateRoots = new Set<string>([packageRoot, process.cwd()]);
  let cursor = packageRoot;
  while (true) {
    candidateRoots.add(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  for (const root of candidateRoots) {
    const binDir = path.join(root, 'node_modules', 'canvaskit-wasm', 'bin');
    const jsPath = path.join(binDir, 'canvaskit.js');
    const wasmPath = path.join(binDir, 'canvaskit.wasm');
    if (fs.existsSync(jsPath) && fs.existsSync(wasmPath)) {
      return {
        binDir,
        jsPath,
        wasmPath,
        source: 'package-relative',
      };
    }
  }

  const fallbackBinDir = path.join(packageRoot, 'node_modules', 'canvaskit-wasm', 'bin');
  return {
    binDir: fallbackBinDir,
    jsPath: path.join(fallbackBinDir, 'canvaskit.js'),
    wasmPath: path.join(fallbackBinDir, 'canvaskit.wasm'),
    source: 'package-relative',
  };
}
