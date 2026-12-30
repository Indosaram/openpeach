#!/usr/bin/env bun
/**
 * Provisions pinned prebuilt Skia artifacts (darwin-arm64, linux-x64, linux-arm64)
 * verified against SHA-256 manifest `native/compositor/skia-deps.json` into a cached
 * directory (default `.cache/skia/<version>-<triple>`) suitable for `-DSKIA_DIR=...`.
 */

import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SkiaArtifactEntry {
  filename: string;
  url: string;
  sha256: string;
  size?: number;
}

export interface SkiaDepsManifest {
  version: string;
  source?: string;
  artifacts: Record<string, SkiaArtifactEntry>;
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_MANIFEST = join(REPO_ROOT, 'native', 'compositor', 'skia-deps.json');
const DEFAULT_CACHE_ROOT = join(REPO_ROOT, '.cache', 'skia');
const STAMP_FILE = '.skia-verified.json';

export function detectHostTriple(
  plat: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  if (plat === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (plat === 'linux' && arch === 'x64') return 'linux-x64';
  if (plat === 'linux' && arch === 'arm64') return 'linux-arm64';
  if (plat === 'win32' && arch === 'x64') return 'win32-x64';
  if (plat === 'win32' && arch === 'arm64') return 'win32-arm64';
  throw new Error(
    `Unsupported host platform/arch for prebuilt Skia: ${plat}-${arch}. ` +
      `Supported triples: darwin-arm64, linux-x64, linux-arm64, win32-x64, win32-arm64.`,
  );
}

export function isValidSha256Hex(value: string): boolean {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value);
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash(hash.digest('hex').toLowerCase()));
  });
}

export function loadManifest(manifestPath: string): SkiaDepsManifest {
  if (!existsSync(manifestPath)) {
    throw new Error(`Skia manifest not found: ${manifestPath}`);
  }
  const raw = readFileSync(manifestPath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in Skia manifest ${manifestPath}: ${(err as Error).message}`);
  }
  const manifest = parsed as Partial<SkiaDepsManifest>;
  if (!manifest || typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error(`Skia manifest ${manifestPath} is missing a valid "version" string.`);
  }
  if (!manifest.artifacts || typeof manifest.artifacts !== 'object') {
    throw new Error(`Skia manifest ${manifestPath} is missing an "artifacts" map.`);
  }
  return manifest as SkiaDepsManifest;
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    // Prefer curl for reliable streaming downloads with retries and timeouts across GitHub CDN redirects.
    const curl = Bun.which('curl');
    if (curl) {
      const proc = Bun.spawn(
        [
          curl,
          '-fSL',
          '--retry',
          '3',
          '--retry-delay',
          '2',
          '--connect-timeout',
          '20',
          '--max-time',
          '300',
          '-A',
          'OpenPeach-Skia-Fetcher/1.0',
          '-o',
          tmpPath,
          url,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        const stderr = await new Response(proc.stderr).text();
        throw new Error(`curl failed (exit ${exitCode}) fetching ${url}: ${stderr.trim()}`);
      }
      renameSync(tmpPath, destPath);
      return;
    }

    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'OpenPeach-Skia-Fetcher/1.0',
      },
    });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} ${res.statusText} fetching ${url}`);
    }
    const writer = Bun.file(tmpPath).writer();
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      writer.write(value);
    }
    await writer.end();
    renameSync(tmpPath, destPath);
  } catch (err) {
    if (existsSync(tmpPath)) {
      rmSync(tmpPath, { force: true });
    }
    throw err;
  }
}

async function extractZip(zipPath: string, outDir: string): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const runExtract = async (cmd: string[]): Promise<{ exitCode: number; stderr: string }> => {
    const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
    const [stderr, exitCode] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stderr: stderr.trim() };
  };

  if (process.platform === 'win32') {
    const sysTar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const tarBin = existsSync(sysTar) ? sysTar : Bun.which('tar');
    if (tarBin) {
      const res = await runExtract([tarBin, '-xf', zipPath, '-C', outDir]);
      if (res.exitCode === 0) return;
    }
    const pwsh = Bun.which('pwsh') ?? Bun.which('powershell');
    if (pwsh) {
      const esc = (p: string) => p.replace(/'/g, "''");
      const res = await runExtract([
        pwsh,
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${esc(zipPath)}' -DestinationPath '${esc(outDir)}' -Force`,
      ]);
      if (res.exitCode === 0) return;
      throw new Error(`Expand-Archive failed (exit ${res.exitCode}) for ${zipPath}: ${res.stderr}`);
    }
    throw new Error(`No ZIP extractor (tar or powershell) found on Windows to extract ${zipPath}`);
  }

  const unzipBin = Bun.which('unzip');
  if (unzipBin) {
    const res = await runExtract([unzipBin, '-q', '-o', zipPath, '-d', outDir]);
    if (res.exitCode !== 0) {
      throw new Error(`unzip failed (exit ${res.exitCode}) for ${zipPath}: ${res.stderr}`);
    }
    return;
  }

  const pythonBin = Bun.which('python3') ?? Bun.which('python');
  if (pythonBin) {
    const res = await runExtract([
      pythonBin,
      '-c',
      'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
      zipPath,
      outDir,
    ]);
    if (res.exitCode !== 0) {
      throw new Error(`python zipfile failed (exit ${res.exitCode}) for ${zipPath}: ${res.stderr}`);
    }
    return;
  }

  const bsdtarBin = Bun.which('bsdtar') ?? Bun.which('tar');
  if (bsdtarBin) {
    const res = await runExtract([bsdtarBin, '-xf', zipPath, '-C', outDir]);
    if (res.exitCode === 0) return;
    throw new Error(`tar failed (exit ${res.exitCode}) for ${zipPath}: ${res.stderr}`);
  }

  throw new Error(`No ZIP extractor (unzip, python3, or bsdtar) found to extract ${zipPath}`);
}

export interface FetchSkiaOptions {
  manifestPath?: string;
  cacheRoot?: string;
  triple?: string;
  quiet?: boolean;
}

export interface FetchSkiaResult {
  skiaDir: string;
  triple: string;
  version: string;
  sha256: string;
  cacheHit: boolean;
}

export async function fetchSkia(options: FetchSkiaOptions = {}): Promise<FetchSkiaResult> {
  const manifestPath = resolve(
    options.manifestPath ?? process.env.OPENPEACH_SKIA_MANIFEST ?? DEFAULT_MANIFEST,
  );
  const cacheRoot = resolve(
    options.cacheRoot ?? process.env.OPENPEACH_SKIA_CACHE_DIR ?? DEFAULT_CACHE_ROOT,
  );
  const triple = options.triple ?? process.env.OPENPEACH_SKIA_TRIPLE ?? detectHostTriple();
  const log = (msg: string) => {
    if (!options.quiet) console.error(`[fetch-skia] ${msg}`);
  };

  const manifest = loadManifest(manifestPath);
  const artifact = manifest.artifacts[triple];
  if (!artifact) {
    throw new Error(
      `No Skia artifact defined for triple "${triple}" in ${manifestPath}. ` +
        `Available: ${Object.keys(manifest.artifacts).join(', ')}`,
    );
  }
  if (!artifact.url || !artifact.filename) {
    throw new Error(`Artifact entry for "${triple}" is missing "url" or "filename".`);
  }
  if (!isValidSha256Hex(artifact.sha256)) {
    throw new Error(
      `Invalid SHA-256 digest in manifest for "${triple}": "${artifact.sha256}" (expected 64 hex chars).`,
    );
  }
  const expectedSha = artifact.sha256.toLowerCase();
  const skiaDir = join(cacheRoot, `${manifest.version}-${triple}`);
  const stampPath = join(skiaDir, STAMP_FILE);

  // Fast path: already extracted and verified against exact same version + sha256.
  if (existsSync(stampPath)) {
    try {
      const stamp = JSON.parse(readFileSync(stampPath, 'utf8')) as {
        version?: string;
        triple?: string;
        sha256?: string;
      };
      if (
        stamp.version === manifest.version &&
        stamp.triple === triple &&
        stamp.sha256?.toLowerCase() === expectedSha &&
        existsSync(join(skiaDir, 'include'))
      ) {
        log(`Using cached Skia (${manifest.version}, ${triple}) at ${skiaDir}`);
        return { skiaDir, triple, version: manifest.version, sha256: expectedSha, cacheHit: true };
      }
    } catch {
      // Fall through to re-verify/re-extract.
    }
  }

  const downloadsDir = join(cacheRoot, 'downloads');
  mkdirSync(downloadsDir, { recursive: true });
  const zipPath = join(downloadsDir, artifact.filename);

  let needDownload = true;
  if (existsSync(zipPath)) {
    const existingSha = await sha256File(zipPath);
    if (existingSha === expectedSha) {
      log(`Verified cached archive ${artifact.filename} (sha256=${existingSha.slice(0, 12)}...)`);
      needDownload = false;
    } else {
      log(
        `Cached archive ${artifact.filename} SHA-256 mismatch (cached=${existingSha}, manifest=${expectedSha}); re-downloading to verify.`,
      );
      rmSync(zipPath, { force: true });
    }
  }

  if (needDownload) {
    log(`Downloading ${artifact.url} ...`);
    await downloadFile(artifact.url, zipPath);
    const actualSha = await sha256File(zipPath);
    if (actualSha !== expectedSha) {
      rmSync(zipPath, { force: true });
      throw new Error(
        `SHA-256 verification failed for ${artifact.filename} (${triple}): ` +
          `expected ${expectedSha}, got ${actualSha}`,
      );
    }
    if (typeof artifact.size === 'number' && artifact.size > 0) {
      const actualSize = statSync(zipPath).size;
      if (actualSize !== artifact.size) {
        rmSync(zipPath, { force: true });
        throw new Error(
          `Size verification failed for ${artifact.filename} (${triple}): ` +
            `expected ${artifact.size} bytes, got ${actualSize} bytes`,
        );
      }
    }
    log(`Verified SHA-256 ${actualSha} for ${artifact.filename}`);
  }

  const stagingDir = `${skiaDir}.staging-${process.pid}-${Date.now()}`;
  try {
    log(`Extracting ${artifact.filename} -> ${skiaDir}`);
    await extractZip(zipPath, stagingDir);
    writeFileSync(
      join(stagingDir, STAMP_FILE),
      JSON.stringify(
        {
          version: manifest.version,
          triple,
          sha256: expectedSha,
          filename: artifact.filename,
          verifiedAt: new Date().toISOString(),
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    if (existsSync(skiaDir)) {
      rmSync(skiaDir, { recursive: true, force: true });
    }
    renameSync(stagingDir, skiaDir);
  } catch (err) {
    if (existsSync(stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true });
    }
    throw err;
  }

  return { skiaDir, triple, version: manifest.version, sha256: expectedSha, cacheHit: false };
}

function parseArgs(argv: string[]): FetchSkiaOptions & { printDir: boolean } {
  const opts: FetchSkiaOptions & { printDir: boolean } = { printDir: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--manifest' && argv[i + 1]) {
      opts.manifestPath = argv[++i];
    } else if (arg === '--cache-dir' && argv[i + 1]) {
      opts.cacheRoot = argv[++i];
    } else if (arg === '--triple' && argv[i + 1]) {
      opts.triple = argv[++i];
    } else if (arg === '--print-dir') {
      opts.printDir = true;
      opts.quiet = true;
    } else if (arg === '--quiet') {
      opts.quiet = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: bun run scripts/fetch-skia.ts [--manifest <path>] [--cache-dir <dir>] [--triple <triple>] [--print-dir] [--quiet]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = await fetchSkia(opts);
    if (opts.printDir) {
      process.stdout.write(`${result.skiaDir}\n`);
    } else {
      console.log(
        JSON.stringify(
          {
            status: 'ok',
            skiaDir: result.skiaDir,
            triple: result.triple,
            version: result.version,
            sha256: result.sha256,
            cacheHit: result.cacheHit,
          },
          null,
          2,
        ),
      );
    }
  } catch (err) {
    console.error(`[fetch-skia] ERROR: ${(err as Error).message}`);
    process.exit(1);
  }
}
