import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ArchiveSecurityError,
  TAR_BLOCK_SIZE,
  extractSafeTarGz,
  packFilteredProjectArchive,
} from '../src/archive';
import {
  ARCHIVE_EXCLUDE_PATTERNS,
  DEFAULT_PERFORMANCE_BUDGETS,
  REMOTE_STREAM_CONTENT_TYPE,
  evaluatePerformanceBudgets,
  type PerformanceBudgets,
  type PerformanceMetrics,
} from '../src/native-verify-types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Helper to craft a raw USTAR tar entry with valid checksum (for adversarial tests).
 */
function craftRawTarGz(
  entries: Array<{
    name: string;
    prefix?: string;
    typeflag?: string;
    mode?: number;
    data?: Uint8Array;
    rawNameBytes?: Uint8Array;
    corruptChecksum?: boolean;
  }>,
  opts?: { truncateByBytes?: number; omitEof?: boolean },
): Uint8Array {
  const encoder = new TextEncoder();
  const blocks: Uint8Array[] = [];

  for (const entry of entries) {
    const header = new Uint8Array(TAR_BLOCK_SIZE);
    const data = entry.data ?? new Uint8Array(0);
    const mode = entry.mode ?? 0o644;

    if (entry.rawNameBytes) {
      header.set(entry.rawNameBytes.subarray(0, 100), 0);
    } else {
      header.set(encoder.encode(entry.name).subarray(0, 100), 0);
    }

    header.set(encoder.encode(mode.toString(8).padStart(7, '0') + '\0'), 100);
    header.set(encoder.encode('0000000\0'), 108);
    header.set(encoder.encode('0000000\0'), 116);
    header.set(encoder.encode(data.byteLength.toString(8).padStart(11, '0') + '\0'), 124);
    header.set(encoder.encode('00000000000\0'), 136);
    header.fill(0x20, 148, 156);

    const typeflag = entry.typeflag ?? '0';
    header[156] = typeflag.charCodeAt(0);

    header.set(encoder.encode('ustar\0'), 257);
    header.set(encoder.encode('00'), 263);

    if (entry.prefix) {
      header.set(encoder.encode(entry.prefix).subarray(0, 155), 345);
    }

    let sum = 0;
    for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
      sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    if (entry.corruptChecksum) {
      sum += 7;
    }
    header.set(encoder.encode(sum.toString(8).padStart(6, '0')), 148);
    header[154] = 0;
    header[155] = 0x20;

    blocks.push(header);

    if (data.byteLength > 0) {
      const paddedSize = Math.ceil(data.byteLength / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
      const payloadBlock = new Uint8Array(paddedSize);
      payloadBlock.set(data, 0);
      blocks.push(payloadBlock);
    }
  }

  if (!opts?.omitEof) {
    blocks.push(new Uint8Array(TAR_BLOCK_SIZE * 2));
  }

  const totalLen = blocks.reduce((acc, b) => acc + b.byteLength, 0);
  const tar = new Uint8Array(totalLen);
  let off = 0;
  for (const b of blocks) {
    tar.set(b, off);
    off += b.byteLength;
  }

  const finalTar =
    opts?.truncateByBytes && opts.truncateByBytes > 0
      ? tar.subarray(0, Math.max(0, tar.byteLength - opts.truncateByBytes))
      : tar;

  return Bun.gzipSync(finalTar);
}

describe('native-verify-types: frozen constants & evaluatePerformanceBudgets', () => {
  test('exports frozen wire protocol and archive exclude constants', () => {
    expect(REMOTE_STREAM_CONTENT_TYPE).toBe('application/x-ndjson; charset=utf-8');
    expect(ARCHIVE_EXCLUDE_PATTERNS).toContain('.git');
    expect(ARCHIVE_EXCLUDE_PATTERNS).toContain('node_modules');
    expect(ARCHIVE_EXCLUDE_PATTERNS).toContain('DerivedData');
    expect(ARCHIVE_EXCLUDE_PATTERNS).toContain('*.xcresult');
    expect(ARCHIVE_EXCLUDE_PATTERNS).toContain('*.trace');
    expect(DEFAULT_PERFORMANCE_BUDGETS.maxColdLaunchMs).toBeGreaterThan(0);
    expect(DEFAULT_PERFORMANCE_BUDGETS.minAvgFps).toBeGreaterThan(0);
  });

  test('passes when all observed metrics are within budget', () => {
    const metrics: PerformanceMetrics = {
      coldLaunchMs: 850,
      peakMemoryMb: 142,
      avgFps: 58.4,
      hitchRatioPercent: 1.2,
      cpuPeakPercent: 38,
      templateUsed: 'Time Profiler',
    };
    const budgets: PerformanceBudgets = {
      maxColdLaunchMs: 2_000,
      maxPeakMemoryMb: 250,
      minAvgFps: 55,
      maxHitchRatioPercent: 3,
      maxBuildMs: 60_000,
    };

    const result = evaluatePerformanceBudgets(metrics, budgets, 12_500);
    expect(result.passed).toBe(true);
    expect(result.violations).toEqual([]);
  });

  test('reports all violations on multi-metric failure including maxBuildMs', () => {
    const metrics: PerformanceMetrics = {
      coldLaunchMs: 3_400,
      peakMemoryMb: 420,
      avgFps: 41.5,
      hitchRatioPercent: 8.9,
      cpuPeakPercent: 95,
    };
    const budgets: PerformanceBudgets = {
      maxColdLaunchMs: 2_500,
      maxPeakMemoryMb: 250,
      minAvgFps: 55,
      maxHitchRatioPercent: 4,
      maxBuildMs: 30_000,
    };

    const result = evaluatePerformanceBudgets(metrics, budgets, 45_000);
    expect(result.passed).toBe(false);
    expect(result.violations).toHaveLength(5);
    expect(result.violations).toEqual([
      { metric: 'coldLaunchMs', observed: 3_400, limit: 2_500, unit: 'ms' },
      { metric: 'peakMemoryMb', observed: 420, limit: 250, unit: 'MB' },
      { metric: 'avgFps', observed: 41.5, limit: 55, unit: 'fps' },
      { metric: 'hitchRatioPercent', observed: 8.9, limit: 4, unit: '%' },
      { metric: 'buildDurationMs', observed: 45_000, limit: 30_000, unit: 'ms' },
    ]);
  });

  test('skips null metrics and omitted buildDurationMs cleanly', () => {
    const metrics: PerformanceMetrics = {
      coldLaunchMs: null,
      peakMemoryMb: null,
      avgFps: null,
      hitchRatioPercent: null,
      cpuPeakPercent: 38,
      templateUsed: 'Time Profiler',
    };
    const result = evaluatePerformanceBudgets(metrics, DEFAULT_PERFORMANCE_BUDGETS);
    expect(result.passed).toBe(true);
    expect(result.violations).toEqual([]);
  });

  test('checks maxBuildMs even when all profiler metrics are null', () => {
    const metrics: PerformanceMetrics = {
      coldLaunchMs: null,
      peakMemoryMb: null,
      avgFps: null,
      hitchRatioPercent: null,
      cpuPeakPercent: null,
    };
    const result = evaluatePerformanceBudgets(metrics, { maxBuildMs: 10_000 }, 15_000);
    expect(result.passed).toBe(false);
    expect(result.violations).toEqual([
      { metric: 'buildDurationMs', observed: 15_000, limit: 10_000, unit: 'ms' },
    ]);
  });
});

describe('archive: packFilteredProjectArchive & extractSafeTarGz', () => {
  test('packs filtered project deterministically, excludes ignored dirs/globs, skips symlinks, and round-trips', async () => {
    const projectDir = makeTempDir('op-archive-src-');
    const outDir1 = makeTempDir('op-archive-out1-');
    const outDir2 = makeTempDir('op-archive-out2-');
    const extractDir = makeTempDir('op-archive-ext-');

    mkdirSync(path.join(projectDir, 'src', 'Views'), { recursive: true });
    mkdirSync(path.join(projectDir, 'node_modules', 'left-pad'), { recursive: true });
    mkdirSync(path.join(projectDir, '.git', 'objects'), { recursive: true });
    mkdirSync(path.join(projectDir, 'DerivedData', 'Build'), { recursive: true });
    mkdirSync(path.join(projectDir, 'Results.xcresult'), { recursive: true });
    mkdirSync(path.join(projectDir, 'Profile.trace'), { recursive: true });

    writeFileSync(path.join(projectDir, 'src', 'App.swift'), 'import SwiftUI\nstruct App {}\n');
    writeFileSync(path.join(projectDir, 'src', 'Views', 'Home.swift'), 'struct HomeView {}\n');
    writeFileSync(path.join(projectDir, 'node_modules', 'left-pad', 'index.js'), 'ignored');
    writeFileSync(path.join(projectDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(path.join(projectDir, 'DerivedData', 'Build', 'bin'), 'ignored');
    writeFileSync(path.join(projectDir, 'Results.xcresult', 'Info.plist'), 'ignored');
    writeFileSync(path.join(projectDir, 'Profile.trace', 'data'), 'ignored');
    // Symlink inside project should be skipped safely
    symlinkSync('/etc/hosts', path.join(projectDir, 'src', 'hosts-link'));

    const tar1 = path.join(outDir1, 'project.tar.gz');
    const tar2 = path.join(outDir2, 'project.tar.gz');

    const res1 = await packFilteredProjectArchive(projectDir, tar1);
    const res2 = await packFilteredProjectArchive(projectDir, tar2);

    expect(res1.fileCount).toBe(2);
    expect(res1.contentHash).toBe(res2.contentHash);
    expect(res1.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(res1.compressedBytes).toBeGreaterThan(0);
    expect(res1.uncompressedBytes).toBe(
      Buffer.byteLength('import SwiftUI\nstruct App {}\n') +
        Buffer.byteLength('struct HomeView {}\n'),
    );

    const tarGzBytes = new Uint8Array(readFileSync(tar1));
    const extracted = await extractSafeTarGz(tarGzBytes, extractDir);
    expect(extracted.fileCount).toBe(2);
    expect(extracted.uncompressedBytes).toBe(res1.uncompressedBytes);
    expect(extracted.contentHash).toBe(res1.contentHash);

    expect(readFileSync(path.join(extractDir, 'src', 'App.swift'), 'utf8')).toBe(
      'import SwiftUI\nstruct App {}\n',
    );
    expect(readFileSync(path.join(extractDir, 'src', 'Views', 'Home.swift'), 'utf8')).toBe(
      'struct HomeView {}\n',
    );
    expect(existsSync(path.join(extractDir, 'node_modules'))).toBe(false);
    expect(existsSync(path.join(extractDir, '.git'))).toBe(false);
    expect(existsSync(path.join(extractDir, 'DerivedData'))).toBe(false);
    expect(existsSync(path.join(extractDir, 'Results.xcresult'))).toBe(false);
    expect(existsSync(path.join(extractDir, 'Profile.trace'))).toBe(false);
    expect(existsSync(path.join(extractDir, 'src', 'hosts-link'))).toBe(false);
  });

  test('handles USTAR paths > 100 bytes cleanly via prefix field (up to 255 bytes)', async () => {
    const projectDir = makeTempDir('op-archive-long-');
    const outDir = makeTempDir('op-archive-long-out-');
    const extractDir = makeTempDir('op-archive-long-ext-');

    const nestedDir = path.join(
      projectDir,
      'packages',
      'very-long-directory-segment-alpha-0123456789',
      'very-long-directory-segment-beta-0123456789',
      'Sources',
    );
    mkdirSync(nestedDir, { recursive: true });
    const fileRel =
      'packages/very-long-directory-segment-alpha-0123456789/very-long-directory-segment-beta-0123456789/Sources/LongPathFeatureView.swift';
    expect(Buffer.byteLength(fileRel)).toBeGreaterThan(100);
    expect(Buffer.byteLength(fileRel)).toBeLessThanOrEqual(255);

    writeFileSync(path.join(projectDir, fileRel), '// long path ok\n');

    const tarPath = path.join(outDir, 'long.tar.gz');
    const packed = await packFilteredProjectArchive(projectDir, tarPath);
    expect(packed.fileCount).toBe(1);

    const extracted = await extractSafeTarGz(new Uint8Array(readFileSync(tarPath)), extractDir);
    expect(extracted.fileCount).toBe(1);
    expect(readFileSync(path.join(extractDir, fileRel), 'utf8')).toBe('// long path ok\n');
  });

  test('rejects path traversal (../../etc/passwd) before writing any file', async () => {
    const destDir = makeTempDir('op-archive-sec-trav-');
    const malicious = craftRawTarGz([
      { name: 'safe.txt', data: new TextEncoder().encode('should-not-be-written') },
      { name: '../../etc/passwd', data: new TextEncoder().encode('root:x:0:0') },
    ]);

    let caught: unknown;
    try {
      await extractSafeTarGz(malicious, destDir);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ArchiveSecurityError);
    expect((caught as ArchiveSecurityError).code).toBe('PATH_TRAVERSAL');
    // Atomic pre-validation guarantee: even the earlier valid entry must NOT be written
    expect(existsSync(path.join(destDir, 'safe.txt'))).toBe(false);
  });

  test('rejects absolute paths (/etc/passwd) and Windows drive letters (C:/evil.txt)', async () => {
    const destDir = makeTempDir('op-archive-sec-abs-');

    const absTar = craftRawTarGz([
      { name: '/etc/passwd', data: new TextEncoder().encode('nope') },
    ]);
    await expect(extractSafeTarGz(absTar, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'PATH_TRAVERSAL',
    });

    const winTar = craftRawTarGz([
      { name: 'C:/Windows/win.ini', data: new TextEncoder().encode('nope') },
    ]);
    await expect(extractSafeTarGz(winTar, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'PATH_TRAVERSAL',
    });
  });

  test('rejects embedded NUL byte smuggling in header path', async () => {
    const destDir = makeTempDir('op-archive-sec-nul-');
    const rawName = new Uint8Array(100);
    const encoded = new TextEncoder().encode('ok.txt\0../../evil.txt');
    rawName.set(encoded, 0);

    const nulTar = craftRawTarGz([
      { name: 'ignored', rawNameBytes: rawName, data: new TextEncoder().encode('x') },
    ]);

    await expect(extractSafeTarGz(nulTar, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'PATH_TRAVERSAL',
    });
  });

  test('rejects symlink (typeflag 2) and hardlink (typeflag 1) entries', async () => {
    const destDir = makeTempDir('op-archive-sec-link-');

    const symlinkTar = craftRawTarGz([{ name: 'link-out', typeflag: '2' }]);
    await expect(extractSafeTarGz(symlinkTar, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'SYMLINK_FORBIDDEN',
    });

    const hardlinkTar = craftRawTarGz([{ name: 'hard-out', typeflag: '1' }]);
    await expect(extractSafeTarGz(hardlinkTar, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'SYMLINK_FORBIDDEN',
    });
  });

  test('rejects gzip-bomb / payload exceeding maxUncompressedBytes without writing to disk', async () => {
    const destDir = makeTempDir('op-archive-sec-bomb-');
    // Highly compressible 256 KB of zeros -> tiny gzip, exceeds 64 KB limit
    const bombPayload = new Uint8Array(256 * 1024);
    const bombTar = craftRawTarGz([{ name: 'bomb.bin', data: bombPayload }]);

    let caught: unknown;
    try {
      await extractSafeTarGz(bombTar, destDir, { maxUncompressedBytes: 64 * 1024 });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ArchiveSecurityError);
    expect((caught as ArchiveSecurityError).code).toBe('UNCOMPRESSED_LIMIT');
    expect(existsSync(path.join(destDir, 'bomb.bin'))).toBe(false);
  });

  test('rejects 10 MB zero-byte gzip bomb during streaming decompression with UNCOMPRESSED_LIMIT', async () => {
    const destDir = makeTempDir('op-archive-sec-zerobomb-');
    // 10 MB of zero bytes compresses to ~10 KB; previously bypassed header loop via early isZeroBlock break
    const zeroBombGz = Bun.gzipSync(new Uint8Array(10 * 1024 * 1024));

    let caught: unknown;
    try {
      await extractSafeTarGz(zeroBombGz, destDir, { maxUncompressedBytes: 64 * 1024 });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ArchiveSecurityError);
    expect((caught as ArchiveSecurityError).code).toBe('UNCOMPRESSED_LIMIT');
  });

  test('rejects USTAR prefix traversal (prefix="a/../../" + name="evil.txt") before writing any file', async () => {
    const destDir = makeTempDir('op-archive-sec-prefix-trav-');
    const malicious = craftRawTarGz([
      { name: 'safe.txt', data: new TextEncoder().encode('should-not-be-written') },
      { prefix: 'a/../../', name: 'evil.txt', data: new TextEncoder().encode('pwned') },
    ]);

    let caught: unknown;
    try {
      await extractSafeTarGz(malicious, destDir);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ArchiveSecurityError);
    expect((caught as ArchiveSecurityError).code).toBe('PATH_TRAVERSAL');
    expect(existsSync(path.join(destDir, 'safe.txt'))).toBe(false);
    expect(existsSync(path.join(destDir, '..', 'evil.txt'))).toBe(false);
  });

  test('rejects truncated, corrupt-checksum, and non-gzip buffers with MALFORMED_TAR', async () => {
    const destDir = makeTempDir('op-archive-sec-malformed-');

    // Non-gzip garbage
    await expect(
      extractSafeTarGz(new Uint8Array([1, 2, 3, 4, 5]), destDir),
    ).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'MALFORMED_TAR',
    });

    // Corrupt checksum
    const badChecksum = craftRawTarGz([
      { name: 'a.txt', data: new TextEncoder().encode('hello'), corruptChecksum: true },
    ]);
    await expect(extractSafeTarGz(badChecksum, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'MALFORMED_TAR',
    });

    // Truncated tar payload (not a multiple of 512)
    const truncated = craftRawTarGz(
      [{ name: 'a.txt', data: new TextEncoder().encode('hello world') }],
      { omitEof: true, truncateByBytes: 100 },
    );
    await expect(extractSafeTarGz(truncated, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'MALFORMED_TAR',
    });
  });

  test('rejects pre-existing leaf symlink overwrite and directory conflict without modifying target', async () => {
    const destDir = makeTempDir('op-archive-sec-leaf-sym-');
    const outsideDir = makeTempDir('op-archive-sec-outside-');
    const targetFile = path.join(outsideDir, 'victim.txt');
    writeFileSync(targetFile, 'ORIGINAL_SECRET', 'utf8');

    // Pre-existing symlink at leaf target path inside destDir
    symlinkSync(targetFile, path.join(destDir, 'overwrite.txt'));

    const archive = craftRawTarGz([
      { name: 'overwrite.txt', data: new TextEncoder().encode('PWNED') },
    ]);

    await expect(extractSafeTarGz(archive, destDir)).rejects.toMatchObject({
      name: 'ArchiveSecurityError',
      code: 'SYMLINK_FORBIDDEN',
    });
    expect(readFileSync(targetFile, 'utf8')).toBe('ORIGINAL_SECRET');

    // Pre-existing directory conflicting with a regular file entry
    const destDir2 = makeTempDir('op-archive-sec-dir-conflict-');
    mkdirSync(path.join(destDir2, 'conflict'), { recursive: true });
    const dirConflictArchive = craftRawTarGz([
      { name: 'conflict', data: new TextEncoder().encode('file-over-dir') },
    ]);
    await expect(extractSafeTarGz(dirConflictArchive, destDir2)).rejects.toBeInstanceOf(
      ArchiveSecurityError,
    );
  });

  test('enforces maxEntries cap in Phase 1 before writing any file to disk', async () => {
    const destDir = makeTempDir('op-archive-sec-maxentries-');
    const archive = craftRawTarGz([
      { name: 'f1.txt', data: new TextEncoder().encode('1') },
      { name: 'f2.txt', data: new TextEncoder().encode('2') },
      { name: 'f3.txt', data: new TextEncoder().encode('3') },
    ]);

    let caught: unknown;
    try {
      await extractSafeTarGz(archive, destDir, { maxEntries: 2 });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ArchiveSecurityError);
    expect((caught as ArchiveSecurityError).code).toBe('UNCOMPRESSED_LIMIT');
    expect(existsSync(path.join(destDir, 'f1.txt'))).toBe(false);
  });
});
