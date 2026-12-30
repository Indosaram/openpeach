#!/usr/bin/env bun
/**
 * Provisions and verifies WebAssembly build & optimization tools required for
 * Phase A SwiftWasm shrinking and direct incremental linking:
 *   1. `wasm-opt` (from Binaryen — via Homebrew or cached release archive with SHA-256 verification)
 *   2. `wasm-ld` (resolved from `~/.swiftly/bin/wasm-ld`, PATH, or Swift SDK toolchain)
 */

import { createHash } from 'node:crypto';
import {
  accessSync,
  constants as fsConstants,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WASM_SWIFT_SDK,
  DEFAULT_WASM_TARGET_TRIPLE,
  getSwiftPmSdksDirs,
  type SwiftPmSdksDirsOptions,
} from '../packages/core/src/swift-sdk-resolver.ts';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_BINARYEN_CACHE_ROOT = join(REPO_ROOT, '.cache', 'binaryen');
const STAMP_FILE = '.binaryen-verified.json';

export const DEFAULT_BINARYEN_VERSION = 'version_123';

export interface BinaryenReleaseArtifact {
  version: string;
  filename: string;
  url: string;
  /** Optional pinned 64-hex SHA-256 digest; when present, strictly enforced. */
  sha256?: string;
}

export interface WasmToolsResolution {
  wasmOptPath: string | null;
  wasmOptVersion: string | null;
  wasmLdPath: string | null;
  wasmLdVersion: string | null;
  source: {
    wasmOpt: 'env' | 'path' | 'homebrew' | 'cache' | 'brew-installed' | 'downloaded' | 'missing';
    wasmLd: 'env' | 'swiftly' | 'path' | 'homebrew' | 'swift-sdk' | 'missing';
  };
}

export interface EnsureWasmToolsOptions {
  cacheRoot?: string;
  binaryenVersion?: string;
  preferDownload?: boolean;
  checkOnly?: boolean;
  quiet?: boolean;
  requireWasmLd?: boolean;
  /** Override artifact map (used in tests for offline / checksum-rejection testing). */
  artifacts?: Record<string, BinaryenReleaseArtifact>;
}

export function detectBinaryenTriple(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  if (platform === 'darwin' && arch === 'arm64') return 'arm64-macos';
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-macos';
  if (platform === 'linux' && arch === 'x64') return 'x86_64-linux';
  if (platform === 'linux' && arch === 'arm64') return 'aarch64-linux';
  if (platform === 'win32' && arch === 'x64') return 'x86_64-windows';
  throw new Error(
    `Unsupported host platform/arch for Binaryen release: ${platform}-${arch}. ` +
      `Supported: darwin-arm64, darwin-x64, linux-x64, linux-arm64, win32-x64.`,
  );
}

export function buildDefaultBinaryenArtifacts(
  version: string = DEFAULT_BINARYEN_VERSION,
): Record<string, BinaryenReleaseArtifact> {
  const triples = [
    'arm64-macos',
    'x86_64-macos',
    'x86_64-linux',
    'aarch64-linux',
    'x86_64-windows',
  ] as const;
  const out: Record<string, BinaryenReleaseArtifact> = {};
  for (const triple of triples) {
    const filename = `binaryen-${version}-${triple}.tar.gz`;
    out[triple] = {
      version,
      filename,
      url: `https://github.com/WebAssembly/binaryen/releases/download/${version}/${filename}`,
    };
  }
  return out;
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

function hostExeName(name: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? `${name}.exe` : name;
}

function isExecutableFile(filePath: string): boolean {
  if (!filePath || !existsSync(filePath)) return false;
  try {
    if (!statSync(filePath).isFile()) return false;
    if (process.platform === 'win32') return true;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readToolVersion(toolPath: string): string | null {
  try {
    const proc = Bun.spawnSync([toolPath, '--version'], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode !== 0) return null;
    const text = (
      new TextDecoder().decode(proc.stdout) || new TextDecoder().decode(proc.stderr)
    ).trim();
    return text.split('\n')[0]?.trim() || null;
  } catch {
    return null;
  }
}

export function resolveWasmLdPath(): {
  path: string | null;
  source: WasmToolsResolution['source']['wasmLd'];
} {
  const envPath = process.env.OPENPEACH_WASM_LD?.trim();
  if (envPath && isExecutableFile(envPath)) {
    return { path: envPath, source: 'env' };
  }

  const wasmLdExe = hostExeName('wasm-ld');
  const swiftlyCandidates = [
    join(os.homedir(), '.swiftly', 'bin', wasmLdExe),
    join(os.homedir(), '.local', 'share', 'swiftly', 'bin', wasmLdExe),
  ];
  for (const swiftlyWasmLd of swiftlyCandidates) {
    if (isExecutableFile(swiftlyWasmLd)) {
      return { path: swiftlyWasmLd, source: 'swiftly' };
    }
  }

  const whichPath = Bun.which('wasm-ld');
  if (whichPath && isExecutableFile(whichPath)) {
    return { path: whichPath, source: 'path' };
  }

  for (const brewCandidate of [
    '/opt/homebrew/opt/lld/bin/wasm-ld',
    '/opt/homebrew/opt/llvm/bin/wasm-ld',
    '/usr/local/opt/lld/bin/wasm-ld',
    '/usr/local/opt/llvm/bin/wasm-ld',
  ]) {
    if (isExecutableFile(brewCandidate)) {
      return { path: brewCandidate, source: 'homebrew' };
    }
  }

  // Fallback: check installed SwiftWasm SDK artifact bundles across all SwiftPM locations
  const sdkWasmLd = resolveWasmLdFromSwiftSdks();
  if (sdkWasmLd) {
    return { path: sdkWasmLd, source: 'swift-sdk' };
  }

  return { path: null, source: 'missing' };
}

export function resolveWasmLdFromSwiftSdks(options?: SwiftPmSdksDirsOptions): string | null {
  for (const swiftSdksRoot of getSwiftPmSdksDirs(options)) {
    if (!existsSync(swiftSdksRoot)) continue;
    try {
      for (const entry of readdirSync(swiftSdksRoot)) {
        if (!entry.includes('wasm')) continue;
        const candidate = join(
          swiftSdksRoot,
          entry,
          DEFAULT_WASM_SWIFT_SDK,
          DEFAULT_WASM_TARGET_TRIPLE,
          'swift.xctoolchain',
          'usr',
          'bin',
          hostExeName('wasm-ld', options?.platform),
        );
        if (isExecutableFile(candidate)) {
          return candidate;
        }
      }
    } catch {
      // Ignore unreadable swift-sdks dir
    }
  }
  return null;
}

export function resolveWasmOptPath(
  cacheRoot: string = process.env.OPENPEACH_BINARYEN_CACHE_DIR ?? DEFAULT_BINARYEN_CACHE_ROOT,
  binaryenVersion: string = DEFAULT_BINARYEN_VERSION,
): {
  path: string | null;
  source: WasmToolsResolution['source']['wasmOpt'];
} {
  const envPath = process.env.OPENPEACH_WASM_OPT?.trim();
  if (envPath && isExecutableFile(envPath)) {
    return { path: envPath, source: 'env' };
  }

  const whichPath = Bun.which('wasm-opt');
  if (whichPath && isExecutableFile(whichPath)) {
    return { path: whichPath, source: 'path' };
  }

  for (const brewCandidate of ['/opt/homebrew/bin/wasm-opt', '/usr/local/bin/wasm-opt']) {
    if (isExecutableFile(brewCandidate)) {
      return { path: brewCandidate, source: 'homebrew' };
    }
  }

  const wasmOptExe = hostExeName('wasm-opt');

  try {
    const triple = detectBinaryenTriple();
    const cachedBin = join(resolve(cacheRoot), `${binaryenVersion}-${triple}`, 'bin', wasmOptExe);
    if (isExecutableFile(cachedBin)) {
      return { path: cachedBin, source: 'cache' };
    }
  } catch {
    // Unsupported triple for cache lookup
  }

  // Also scan any versioned binaryen directory inside cacheRoot
  const resolvedCache = resolve(cacheRoot);
  if (existsSync(resolvedCache)) {
    try {
      for (const entry of readdirSync(resolvedCache).sort().reverse()) {
        const candidate = join(resolvedCache, entry, 'bin', wasmOptExe);
        if (isExecutableFile(candidate)) {
          return { path: candidate, source: 'cache' };
        }
      }
    } catch {
      // Ignore unreadable cache dir
    }
  }

  return { path: null, source: 'missing' };
}

export function resolveWasmTools(
  cacheRoot: string = process.env.OPENPEACH_BINARYEN_CACHE_DIR ?? DEFAULT_BINARYEN_CACHE_ROOT,
): WasmToolsResolution {
  const opt = resolveWasmOptPath(cacheRoot);
  const ld = resolveWasmLdPath();
  return {
    wasmOptPath: opt.path,
    wasmOptVersion: opt.path ? readToolVersion(opt.path) : null,
    wasmLdPath: ld.path,
    wasmLdVersion: ld.path ? readToolVersion(ld.path) : null,
    source: {
      wasmOpt: opt.source,
      wasmLd: ld.source,
    },
  };
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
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
          'OpenPeach-WasmTools/1.0',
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
      headers: { 'User-Agent': 'OpenPeach-WasmTools/1.0' },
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

async function provisionBinaryenViaDownload(
  cacheRoot: string,
  version: string,
  artifacts: Record<string, BinaryenReleaseArtifact>,
  log: (msg: string) => void,
): Promise<string> {
  const triple = detectBinaryenTriple();
  const artifact = artifacts[triple];
  if (!artifact) {
    throw new Error(
      `No Binaryen artifact defined for triple "${triple}". Available: ${Object.keys(artifacts).join(', ')}`,
    );
  }
  if (artifact.sha256 !== undefined && !isValidSha256Hex(artifact.sha256)) {
    throw new Error(
      `Invalid SHA-256 digest for Binaryen "${triple}": "${artifact.sha256}" (expected 64 hex chars).`,
    );
  }

  const installDir = join(resolve(cacheRoot), `${artifact.version}-${triple}`);
  const stampPath = join(installDir, STAMP_FILE);
  const wasmOptBin = join(installDir, 'bin', hostExeName('wasm-opt'));

  if (existsSync(stampPath) && isExecutableFile(wasmOptBin)) {
    try {
      const stamp = JSON.parse(readFileSync(stampPath, 'utf8')) as {
        version?: string;
        triple?: string;
        sha256?: string;
      };
      const shaMatches =
        !artifact.sha256 || stamp.sha256?.toLowerCase() === artifact.sha256.toLowerCase();
      if (stamp.version === artifact.version && stamp.triple === triple && shaMatches) {
        return wasmOptBin;
      }
    } catch {
      // Fall through and re-download
    }
  }

  mkdirSync(resolve(cacheRoot), { recursive: true });
  const archivePath = join(resolve(cacheRoot), artifact.filename);
  log(`Downloading Binaryen ${artifact.version} (${triple}) from ${artifact.url} ...`);
  await downloadFile(artifact.url, archivePath);

  const actualSha = await sha256File(archivePath);
  if (artifact.sha256 && actualSha !== artifact.sha256.toLowerCase()) {
    rmSync(archivePath, { force: true });
    throw new Error(
      `SHA-256 mismatch for ${artifact.filename}: expected ${artifact.sha256.toLowerCase()}, got ${actualSha}`,
    );
  }

  const stageDir = `${installDir}.stage-${process.pid}-${Date.now()}`;
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const tarBin =
    process.platform === 'win32'
      ? existsSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'))
        ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar'
      : 'tar';
  const tarProc = Bun.spawn([tarBin, '-xzf', archivePath, '-C', stageDir, '--strip-components=1'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const tarExit = await tarProc.exited;
  if (tarExit !== 0) {
    const stderr = await new Response(tarProc.stderr).text();
    rmSync(stageDir, { recursive: true, force: true });
    throw new Error(`tar extraction failed (exit ${tarExit}) for ${archivePath}: ${stderr.trim()}`);
  }

  rmSync(installDir, { recursive: true, force: true });
  renameSync(stageDir, installDir);

  if (!isExecutableFile(wasmOptBin)) {
    throw new Error(`Extracted Binaryen archive did not contain executable ${wasmOptBin}`);
  }

  writeFileSync(
    stampPath,
    JSON.stringify(
      {
        version: artifact.version,
        triple,
        sha256: actualSha,
        url: artifact.url,
        verifiedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  return wasmOptBin;
}

async function provisionBinaryenViaHomebrew(log: (msg: string) => void): Promise<string | null> {
  const brew = Bun.which('brew') ?? (isExecutableFile('/opt/homebrew/bin/brew') ? '/opt/homebrew/bin/brew' : null);
  if (!brew) return null;

  log('Installing binaryen via Homebrew (`brew install binaryen`) ...');
  const proc = Bun.spawn([brew, 'install', 'binaryen'], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1' },
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderr = await new Response(proc.stderr).text();
    log(`Homebrew binaryen install failed (exit ${exitCode}): ${stderr.trim()}`);
    return null;
  }

  const resolved = resolveWasmOptPath();
  return resolved.path;
}

export async function ensureWasmTools(
  options: EnsureWasmToolsOptions = {},
): Promise<WasmToolsResolution> {
  const cacheRoot = resolve(
    options.cacheRoot ?? process.env.OPENPEACH_BINARYEN_CACHE_DIR ?? DEFAULT_BINARYEN_CACHE_ROOT,
  );
  const binaryenVersion = options.binaryenVersion ?? DEFAULT_BINARYEN_VERSION;
  const preferDownload =
    options.preferDownload ?? process.env.OPENPEACH_WASM_TOOLS_NO_BREW === '1';
  const requireWasmLd = options.requireWasmLd ?? true;
  const log = (msg: string) => {
    if (!options.quiet) console.error(`[ensure-wasm-tools] ${msg}`);
  };

  const ld = resolveWasmLdPath();
  if (requireWasmLd && !ld.path) {
    throw new Error(
      `wasm-ld not found (checked OPENPEACH_WASM_LD, ~/.swiftly/bin/wasm-ld, PATH, Homebrew lld, Swift SDK). ` +
        `Install Swiftly + SwiftWasm 6.4.3 toolchain or set OPENPEACH_WASM_LD.`,
    );
  }

  let opt = resolveWasmOptPath(cacheRoot, binaryenVersion);
  if (!opt.path && !options.checkOnly) {
    if (!preferDownload && process.platform === 'darwin') {
      const brewPath = await provisionBinaryenViaHomebrew(log);
      if (brewPath) {
        opt = { path: brewPath, source: 'brew-installed' };
      }
    }
    if (!opt.path) {
      const artifacts = options.artifacts ?? buildDefaultBinaryenArtifacts(binaryenVersion);
      const downloadedPath = await provisionBinaryenViaDownload(
        cacheRoot,
        binaryenVersion,
        artifacts,
        log,
      );
      opt = { path: downloadedPath, source: 'downloaded' };
    }
  }

  if (!opt.path && !options.checkOnly) {
    throw new Error('Failed to provision wasm-opt (binaryen).');
  }

  const wasmOptVersion = opt.path ? readToolVersion(opt.path) : null;
  const wasmLdVersion = ld.path ? readToolVersion(ld.path) : null;

  return {
    wasmOptPath: opt.path,
    wasmOptVersion,
    wasmLdPath: ld.path,
    wasmLdVersion,
    source: {
      wasmOpt: opt.source,
      wasmLd: ld.source,
    },
  };
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  const quiet =
    args.has('--quiet') ||
    args.has('--json') ||
    args.has('--print-wasm-opt') ||
    args.has('--print-wasm-ld');

  try {
    const result = await ensureWasmTools({
      checkOnly: args.has('--check-only'),
      preferDownload: args.has('--prefer-download'),
      quiet,
    });
    if (args.has('--print-wasm-opt')) {
      console.log(result.wasmOptPath ?? '');
    } else if (args.has('--print-wasm-ld')) {
      console.log(result.wasmLdPath ?? '');
    } else if (args.has('--json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `[ensure-wasm-tools] wasm-opt: ${result.wasmOptPath} (${result.wasmOptVersion ?? 'unknown'}, source=${result.source.wasmOpt})`,
      );
      console.log(
        `[ensure-wasm-tools] wasm-ld:  ${result.wasmLdPath} (${result.wasmLdVersion ?? 'unknown'}, source=${result.source.wasmLd})`,
      );
    }
  } catch (err) {
    console.error(`[ensure-wasm-tools] ERROR: ${(err as Error).message}`);
    process.exit(1);
  }
}
