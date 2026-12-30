/**
 * OpenPeach QA — Pure-TypeScript USTAR Archive Packer & Security-Hardened Extractor
 *
 * Zero-external-binary, cross-platform POSIX USTAR `.tar.gz` packer and validator
 * backed by `Bun.gzipSync` and `node:zlib` `gunzipSync` with `maxOutputLength`.
 *
 * Security invariants:
 * - Validates EVERY USTAR header and cumulative uncompressed byte count BEFORE
 *   creating or writing a single byte to disk.
 * - Rejects `..` path traversal, leading `/` or `\`, Windows drive letters (`C:`),
 *   embedded NUL bytes, symlinks (`'2'`) and hardlinks (`'1'`), non-regular/non-dir
 *   special device entries, truncated/corrupt headers, and gzip bombs exceeding
 *   `maxUncompressedBytes`.
 * - Verifies canonicalized (`realpathSync`) target paths remain strictly confined
 *   inside `destDir`.
 */

import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ARCHIVE_EXCLUDE_PATTERNS } from './native-verify-types';

export const TAR_BLOCK_SIZE = 512;
export const DEFAULT_MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024; // 500 MB
export const DEFAULT_MAX_ENTRIES = 20_000;
const USTAR_NAME_MAX_BYTES = 100;
const USTAR_PREFIX_MAX_BYTES = 155;
const USTAR_MAX_FILE_SIZE = 0o77777777777; // ~8 GiB USTAR octal limit

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export type ArchiveSecurityErrorCode =
  | 'PATH_TRAVERSAL'
  | 'SYMLINK_FORBIDDEN'
  | 'UNCOMPRESSED_LIMIT'
  | 'MALFORMED_TAR';

export class ArchiveSecurityError extends Error {
  readonly code: ArchiveSecurityErrorCode;

  constructor(code: ArchiveSecurityErrorCode, message: string) {
    super(message);
    this.name = 'ArchiveSecurityError';
    this.code = code;
  }
}

export interface PackArchiveOptions {
  excludePatterns?: readonly string[];
  maxUncompressedBytes?: number;
}

export interface PackArchiveResult {
  archivePath: string;
  contentHash: string;
  fileCount: number;
  compressedBytes: number;
  uncompressedBytes: number;
}

export interface ExtractArchiveOptions {
  maxUncompressedBytes?: number;
  maxEntries?: number;
}

export interface ExtractArchiveResult {
  fileCount: number;
  uncompressedBytes: number;
  contentHash: string;
}

interface CompiledExcludePattern {
  isPathPattern: boolean;
  regex: RegExp;
}

interface CollectedFile {
  relPosix: string;
  fullPath: string;
  size: number;
  mode: number;
  dev: number;
  ino: number;
}

interface ValidatedTarEntry {
  relPosix: string;
  isDir: boolean;
  mode: number;
  data: Uint8Array;
}

function globToRegex(pattern: string): RegExp {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

function compileExcludePatterns(patterns: readonly string[]): CompiledExcludePattern[] {
  const compiled: CompiledExcludePattern[] = [];
  for (const raw of patterns) {
    const normalized = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!normalized) continue;
    compiled.push({
      isPathPattern: normalized.includes('/'),
      regex: globToRegex(normalized),
    });
  }
  return compiled;
}

function isExcluded(
  relPosix: string,
  entryName: string,
  compiled: readonly CompiledExcludePattern[],
): boolean {
  for (const pat of compiled) {
    if (pat.isPathPattern) {
      if (pat.regex.test(relPosix)) return true;
    } else {
      if (pat.regex.test(entryName)) return true;
    }
  }
  return false;
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function collectProjectFiles(
  rootDir: string,
  compiledExcludes: readonly CompiledExcludePattern[],
): CollectedFile[] {
  const collected: CollectedFile[] = [];

  function walk(absDir: string, relPrefix: string): void {
    const entries = readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => compareCodePoint(a.name, b.name));

    for (const entry of entries) {
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (isExcluded(relPosix, entry.name, compiledExcludes)) {
        continue;
      }

      const fullPath = path.join(absDir, entry.name);
      const stat = lstatSync(fullPath);

      // Skip symlinks safely — never follow into external paths or pack symlink entries.
      if (stat.isSymbolicLink()) {
        continue;
      }

      if (stat.isDirectory()) {
        walk(fullPath, relPosix);
      } else if (stat.isFile()) {
        collected.push({
          relPosix,
          fullPath,
          size: stat.size,
          mode: (stat.mode & 0o111) !== 0 ? 0o755 : 0o644,
          dev: stat.dev,
          ino: stat.ino,
        });
      }
    }
  }

  walk(rootDir, '');
  collected.sort((a, b) => compareCodePoint(a.relPosix, b.relPosix));
  return collected;
}

/**
 * Reads the exact regular file the scan lstat'ed. Opening with O_NOFOLLOW and comparing the fd's
 * dev/ino stops a path swapped for a symlink (or another file) from packing content from outside
 * the project, and the size check keeps the buffer and maxUncompressedBytes sized from the scan.
 */
function readCollectedFile(file: CollectedFile): Buffer {
  const changed = (detail: string) =>
    new Error(`File "${file.relPosix}" changed while packing (${detail}); retry once writes settle`);

  let fd: number;
  try {
    fd = openSync(file.fullPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ELOOP') throw changed('replaced by a symlink');
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino) {
      throw changed('replaced by a different file');
    }
    const bytes = readFileSync(fd);
    if (bytes.byteLength !== file.size) {
      throw changed(`${file.size} -> ${bytes.byteLength} bytes`);
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

/**
 * Splits a POSIX relative path into USTAR `(prefix, name)` components so that
 * `prefix <= 155` UTF-8 bytes and `name <= 100` UTF-8 bytes.
 */
function splitUstarPath(relPosix: string): { prefix: string; name: string } {
  const fullBytes = textEncoder.encode(relPosix);
  if (fullBytes.length <= USTAR_NAME_MAX_BYTES) {
    return { prefix: '', name: relPosix };
  }
  if (fullBytes.length > USTAR_PREFIX_MAX_BYTES + 1 + USTAR_NAME_MAX_BYTES) {
    throw new Error(
      `Path exceeds USTAR maximum length (255 bytes): "${relPosix}" (${fullBytes.length} bytes)`,
    );
  }

  // Find a '/' boundary that satisfies both prefix <= 155 bytes and name <= 100 bytes.
  let splitIdx = -1;
  for (let i = relPosix.length - 1; i >= 0; i--) {
    if (relPosix[i] !== '/') continue;
    const prefix = relPosix.slice(0, i);
    const name = relPosix.slice(i + 1);
    if (!prefix || !name) continue;
    const prefixLen = textEncoder.encode(prefix).length;
    const nameLen = textEncoder.encode(name).length;
    if (prefixLen <= USTAR_PREFIX_MAX_BYTES && nameLen <= USTAR_NAME_MAX_BYTES) {
      splitIdx = i;
      break;
    }
  }

  if (splitIdx === -1) {
    throw new Error(
      `Path cannot be split within USTAR prefix (<=155B) and name (<=100B) limits: "${relPosix}"`,
    );
  }

  return {
    prefix: relPosix.slice(0, splitIdx),
    name: relPosix.slice(splitIdx + 1),
  };
}

function writeAsciiField(target: Uint8Array, offset: number, length: number, value: string): void {
  const encoded = textEncoder.encode(value);
  if (encoded.length > length) {
    throw new Error(`USTAR field overflow at offset ${offset}: ${encoded.length} > ${length}`);
  }
  target.set(encoded, offset);
}

function writeOctalField(target: Uint8Array, offset: number, length: number, value: number): void {
  const digits = length - 1;
  const octal = Math.trunc(value).toString(8);
  if (octal.length > digits) {
    throw new Error(`USTAR octal field overflow at offset ${offset}: ${value}`);
  }
  const padded = octal.padStart(digits, '0');
  writeAsciiField(target, offset, digits, padded);
  target[offset + digits] = 0;
}

function computeHeaderChecksum(header: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
    // Checksum field (bytes 148..155) is treated as 8 ASCII spaces (0x20).
    sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
  }
  return sum;
}

function buildUstarHeader(relPosix: string, size: number, mode: number): Uint8Array {
  if (size < 0 || size > USTAR_MAX_FILE_SIZE) {
    throw new Error(`File "${relPosix}" size ${size} exceeds USTAR maximum (${USTAR_MAX_FILE_SIZE})`);
  }

  const { prefix, name } = splitUstarPath(relPosix);
  const header = new Uint8Array(TAR_BLOCK_SIZE);

  writeAsciiField(header, 0, USTAR_NAME_MAX_BYTES, name);
  writeOctalField(header, 100, 8, mode);
  writeOctalField(header, 108, 8, 0); // uid = 0 (deterministic)
  writeOctalField(header, 116, 8, 0); // gid = 0 (deterministic)
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, 0); // mtime = 0 (deterministic)

  // Placeholder spaces for checksum field
  header.fill(0x20, 148, 156);

  // Typeflag '0' = regular file
  header[156] = 0x30;

  // USTAR magic ("ustar\0") and version ("00")
  writeAsciiField(header, 257, 6, 'ustar\0');
  writeAsciiField(header, 263, 2, '00');

  // devmajor / devminor = 0
  writeOctalField(header, 329, 8, 0);
  writeOctalField(header, 337, 8, 0);

  if (prefix) {
    writeAsciiField(header, 345, USTAR_PREFIX_MAX_BYTES, prefix);
  }

  const checksum = computeHeaderChecksum(header);
  const checksumStr = checksum.toString(8).padStart(6, '0');
  writeAsciiField(header, 148, 6, checksumStr);
  header[154] = 0;
  header[155] = 0x20;

  return header;
}

/**
 * Packs a project directory into a deterministic, filtered USTAR `.tar.gz` archive.
 *
 * Excludes `ARCHIVE_EXCLUDE_PATTERNS` by default (plus any custom `excludePatterns`),
 * skips symlinks safely, sorts paths deterministically, and returns a SHA-256
 * `contentHash` over the deterministic uncompressed tar stream.
 */
export async function packFilteredProjectArchive(
  projectDir: string,
  outTarGzPath: string,
  opts: PackArchiveOptions = {},
): Promise<PackArchiveResult> {
  const rootDir = path.resolve(projectDir);
  const rootStat = lstatSync(rootDir);
  if (!rootStat.isDirectory()) {
    throw new Error(`projectDir is not a directory: ${rootDir}`);
  }

  const maxUncompressedBytes = opts.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  if (!Number.isFinite(maxUncompressedBytes) || maxUncompressedBytes <= 0) {
    throw new Error(`Invalid maxUncompressedBytes: ${maxUncompressedBytes}`);
  }

  const excludePatterns = opts.excludePatterns ?? ARCHIVE_EXCLUDE_PATTERNS;
  const compiledExcludes = compileExcludePatterns(excludePatterns);
  const files = collectProjectFiles(rootDir, compiledExcludes);

  let uncompressedBytes = 0;
  let totalTarBytes = TAR_BLOCK_SIZE * 2; // EOF two 512-byte zero blocks

  for (const file of files) {
    uncompressedBytes += file.size;
    if (uncompressedBytes > maxUncompressedBytes) {
      throw new ArchiveSecurityError(
        'UNCOMPRESSED_LIMIT',
        `Project uncompressed size (${uncompressedBytes} bytes) exceeds limit (${maxUncompressedBytes} bytes)`,
      );
    }
    const paddedSize = Math.ceil(file.size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    totalTarBytes += TAR_BLOCK_SIZE + paddedSize;
  }

  const tarBuffer = new Uint8Array(totalTarBytes);
  let offset = 0;

  for (const file of files) {
    const fileBytes = readCollectedFile(file);
    const header = buildUstarHeader(file.relPosix, fileBytes.byteLength, file.mode);
    tarBuffer.set(header, offset);
    offset += TAR_BLOCK_SIZE;

    tarBuffer.set(fileBytes, offset);
    const paddedSize = Math.ceil(fileBytes.byteLength / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    offset += paddedSize;
  }

  // Deterministic SHA-256 over canonical uncompressed USTAR stream
  const contentHash = createHash('sha256').update(tarBuffer).digest('hex');

  const compressed = Bun.gzipSync(tarBuffer);
  const resolvedOut = path.resolve(outTarGzPath);
  mkdirSync(path.dirname(resolvedOut), { recursive: true });
  await Bun.write(resolvedOut, compressed);

  return {
    archivePath: resolvedOut,
    contentHash,
    fileCount: files.length,
    compressedBytes: compressed.byteLength,
    uncompressedBytes,
  };
}

function isZeroBlock(buf: Uint8Array, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
    if (buf[offset + i] !== 0) return false;
  }
  return true;
}

/**
 * Reads a NUL-terminated ASCII/UTF-8 USTAR string field and rejects embedded NUL
 * smuggling (non-zero bytes appearing after the first NUL byte).
 */
function readUstarPathField(
  header: Uint8Array,
  offset: number,
  length: number,
  fieldName: string,
): string {
  let firstNul = -1;
  for (let i = 0; i < length; i++) {
    const byte = header[offset + i]!;
    if (byte === 0) {
      if (firstNul === -1) firstNul = i;
    } else if (firstNul !== -1) {
      throw new ArchiveSecurityError(
        'PATH_TRAVERSAL',
        `Embedded NUL byte detected in USTAR ${fieldName} field`,
      );
    }
  }
  const end = firstNul === -1 ? length : firstNul;
  return textDecoder.decode(header.subarray(offset, offset + end));
}

function parseOctalField(header: Uint8Array, offset: number, length: number, fieldName: string): number {
  let end = length;
  for (let i = 0; i < length; i++) {
    if (header[offset + i] === 0) {
      end = i;
      break;
    }
  }
  const raw = textDecoder.decode(header.subarray(offset, offset + end)).trim();
  if (!raw) {
    throw new ArchiveSecurityError('MALFORMED_TAR', `Empty octal field "${fieldName}" in tar header`);
  }
  if (!/^[0-7]+$/.test(raw)) {
    throw new ArchiveSecurityError(
      'MALFORMED_TAR',
      `Invalid octal value "${raw}" in tar header field "${fieldName}"`,
    );
  }
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new ArchiveSecurityError(
      'MALFORMED_TAR',
      `Out-of-range octal value "${raw}" in tar header field "${fieldName}"`,
    );
  }
  return parsed;
}

/**
 * Validates and normalizes an archive entry path against traversal, absolute paths,
 * Windows drive letters, NUL bytes, and confinement within `resolvedDest`.
 */
function validateEntryPath(rawPath: string, isDir: boolean, resolvedDest: string): string {
  if (rawPath.includes('\0')) {
    throw new ArchiveSecurityError('PATH_TRAVERSAL', 'Archive entry path contains NUL byte');
  }

  // Strip trailing slashes only for directory entries
  const trimmed = isDir ? rawPath.replace(/\/+$/, '') : rawPath;
  if (!trimmed && !isDir) {
    throw new ArchiveSecurityError('PATH_TRAVERSAL', 'Archive entry has empty file path');
  }

  // Reject leading slash or backslash (POSIX / Windows absolute paths)
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new ArchiveSecurityError(
      'PATH_TRAVERSAL',
      `Absolute path forbidden in archive: "${rawPath}"`,
    );
  }

  // Reject Windows drive letters (e.g. C:, D:\foo, c:foo)
  if (/^[A-Za-z]:/.test(trimmed)) {
    throw new ArchiveSecurityError(
      'PATH_TRAVERSAL',
      `Windows drive-letter path forbidden in archive: "${rawPath}"`,
    );
  }

  // Reject backslashes outright to avoid cross-platform separator confusion
  if (trimmed.includes('\\')) {
    throw new ArchiveSecurityError(
      'PATH_TRAVERSAL',
      `Backslash path separator forbidden in archive: "${rawPath}"`,
    );
  }

  const rawSegments = trimmed.split('/');
  const cleanSegments: string[] = [];

  for (const seg of rawSegments) {
    if (seg === '' || seg === '.') {
      continue;
    }
    if (seg === '..') {
      throw new ArchiveSecurityError(
        'PATH_TRAVERSAL',
        `Path traversal ("..") forbidden in archive: "${rawPath}"`,
      );
    }
    if (/^[A-Za-z]:/.test(seg)) {
      throw new ArchiveSecurityError(
        'PATH_TRAVERSAL',
        `Windows drive-letter segment forbidden in archive: "${rawPath}"`,
      );
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    if (isDir) return '';
    throw new ArchiveSecurityError(
      'PATH_TRAVERSAL',
      `Archive file entry resolves to empty path: "${rawPath}"`,
    );
  }

  const relPosix = cleanSegments.join('/');
  const candidate = path.resolve(resolvedDest, ...cleanSegments);
  const relFromDest = path.relative(resolvedDest, candidate);
  if (relFromDest === '..' || relFromDest.startsWith('..' + path.sep) || path.isAbsolute(relFromDest)) {
    throw new ArchiveSecurityError(
      'PATH_TRAVERSAL',
      `Archive entry escapes destination directory: "${rawPath}"`,
    );
  }

  return relPosix;
}

/**
 * Validates EVERY USTAR header and cumulative uncompressed size in `tarGzBytes`
 * BEFORE writing any byte to disk, then extracts regular files and directories
 * safely into `destDir`.
 */
export async function extractSafeTarGz(
  tarGzBytes: Uint8Array,
  destDir: string,
  opts: ExtractArchiveOptions = {},
): Promise<ExtractArchiveResult> {
  const maxUncompressedBytes = opts.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  if (!Number.isFinite(maxUncompressedBytes) || maxUncompressedBytes <= 0) {
    throw new Error(`Invalid maxUncompressedBytes: ${maxUncompressedBytes}`);
  }
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (!Number.isFinite(maxEntries) || maxEntries <= 0) {
    throw new Error(`Invalid maxEntries: ${maxEntries}`);
  }

  if (tarGzBytes.byteLength === 0) {
    throw new ArchiveSecurityError('MALFORMED_TAR', 'Empty gzip input');
  }

  // Cap total decompressed tar stream size tightly during streaming gunzip so
  // gzip bombs (including all-zero streams) cannot allocate unbounded memory
  // or bypass `maxUncompressedBytes` via early zero-block EOF termination.
  const tarOverheadAllowance = Math.min(Math.floor(maxUncompressedBytes) + 65_536, 64 * 1024 * 1024);
  const maxTarBytes = Math.floor(maxUncompressedBytes) + tarOverheadAllowance;

  let tarBytes: Uint8Array;
  try {
    const decompressed = gunzipSync(tarGzBytes, { maxOutputLength: maxTarBytes });
    tarBytes = new Uint8Array(decompressed.buffer, decompressed.byteOffset, decompressed.byteLength);
  } catch (err) {
    const errCode = (err as { code?: unknown } | null)?.code;
    if (errCode === 'ERR_BUFFER_TOO_LARGE') {
      throw new ArchiveSecurityError(
        'UNCOMPRESSED_LIMIT',
        `Decompressed gzip archive exceeds maximum allowed tar stream size (${maxTarBytes} bytes for limit ${maxUncompressedBytes} bytes)`,
      );
    }
    throw new ArchiveSecurityError(
      'MALFORMED_TAR',
      `Failed to decompress gzip archive: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (tarBytes.byteLength > maxTarBytes) {
    throw new ArchiveSecurityError(
      'UNCOMPRESSED_LIMIT',
      `Decompressed tar stream (${tarBytes.byteLength} bytes) exceeds limit (${maxTarBytes} bytes)`,
    );
  }

  if (tarBytes.byteLength === 0) {
    throw new ArchiveSecurityError('MALFORMED_TAR', 'Decompressed tar archive is empty');
  }

  if (tarBytes.byteLength % TAR_BLOCK_SIZE !== 0) {
    throw new ArchiveSecurityError(
      'MALFORMED_TAR',
      `Truncated tar archive: length ${tarBytes.byteLength} is not a multiple of ${TAR_BLOCK_SIZE}`,
    );
  }

  const resolvedDest = path.resolve(destDir);
  const validatedEntries: ValidatedTarEntry[] = [];
  let cumulativeUncompressedBytes = 0;
  let fileCount = 0;
  let offset = 0;

  let pendingPaxPath: string | null = null;

  // Phase 1: Strictly parse and validate ALL entries before touching the filesystem.
  while (offset < tarBytes.byteLength) {
    if (offset + TAR_BLOCK_SIZE > tarBytes.byteLength) {
      throw new ArchiveSecurityError('MALFORMED_TAR', 'Truncated tar header block');
    }

    if (isZeroBlock(tarBytes, offset)) {
      // Standard tar end-of-archive marker (two 512-byte zero blocks, or trailing zeros).
      break;
    }

    const header = tarBytes.subarray(offset, offset + TAR_BLOCK_SIZE);

    // Verify header checksum
    const storedChecksum = parseOctalField(header, 148, 8, 'chksum');
    const computedChecksum = computeHeaderChecksum(header);
    if (storedChecksum !== computedChecksum) {
      throw new ArchiveSecurityError(
        'MALFORMED_TAR',
        `Tar header checksum mismatch at offset ${offset} (expected ${storedChecksum}, got ${computedChecksum})`,
      );
    }

    // Check typeflag
    const typeByte = header[156]!;
    const typeChar = typeByte === 0 ? '0' : String.fromCharCode(typeByte);

    if (typeChar === '1' || typeChar === '2' || typeChar === 'K') {
      throw new ArchiveSecurityError(
        'SYMLINK_FORBIDDEN',
        `Forbidden link entry (typeflag '${typeChar}') in archive at offset ${offset}`,
      );
    }

    // Support PAX extended headers ('x' per-file metadata, 'g' global metadata) emitted by macOS BSD tar
    if (typeChar === 'x' || typeChar === 'g') {
      const paxSize = parseOctalField(header, 124, 12, 'size');
      if (paxSize > 65_536) {
        throw new ArchiveSecurityError('MALFORMED_TAR', `PAX extended header too large (${paxSize} bytes)`);
      }
      const paxStart = offset + TAR_BLOCK_SIZE;
      const paxEnd = paxStart + paxSize;
      const paxNext = paxStart + Math.ceil(paxSize / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
      if (paxEnd > tarBytes.byteLength || paxNext > tarBytes.byteLength) {
        throw new ArchiveSecurityError('MALFORMED_TAR', `Truncated PAX header at offset ${offset}`);
      }
      const paxText = new TextDecoder().decode(tarBytes.subarray(paxStart, paxEnd));
      pendingPaxPath = null;
      for (const line of paxText.split('\n')) {
        const sp = line.indexOf(' ');
        if (sp === -1) continue;
        const kv = line.slice(sp + 1);
        if (kv.startsWith('linkpath=')) {
          throw new ArchiveSecurityError('SYMLINK_FORBIDDEN', `Forbidden PAX linkpath at offset ${offset}`);
        }
        if (kv.startsWith('size=')) {
          throw new ArchiveSecurityError('MALFORMED_TAR', `Unsupported PAX size override at offset ${offset}`);
        }
        if (kv.startsWith('path=')) {
          if (typeChar === 'g') {
            throw new ArchiveSecurityError('MALFORMED_TAR', `Forbidden global PAX path override at offset ${offset}`);
          }
          pendingPaxPath = kv.slice('path='.length);
        }
      }
      offset = paxNext;
      continue;
    }

    if (typeChar !== '0' && typeChar !== '5') {
      throw new ArchiveSecurityError(
        'MALFORMED_TAR',
        `Unsupported tar entry typeflag '${typeChar}' at offset ${offset}`,
      );
    }

    const isDir = typeChar === '5';
    const name = readUstarPathField(header, 0, USTAR_NAME_MAX_BYTES, 'name');
    const prefix = readUstarPathField(header, 345, USTAR_PREFIX_MAX_BYTES, 'prefix');
    const rawPath = pendingPaxPath ?? (prefix ? `${prefix}/${name}` : name);
    pendingPaxPath = null;

    const relPosix = validateEntryPath(rawPath, isDir, resolvedDest);
    const mode = parseOctalField(header, 100, 8, 'mode');
    const size = parseOctalField(header, 124, 12, 'size');

    if (isDir && size !== 0) {
      throw new ArchiveSecurityError(
        'MALFORMED_TAR',
        `Directory entry "${rawPath}" has non-zero size ${size}`,
      );
    }

    cumulativeUncompressedBytes += size;
    if (cumulativeUncompressedBytes > maxUncompressedBytes) {
      throw new ArchiveSecurityError(
        'UNCOMPRESSED_LIMIT',
        `Archive uncompressed payload (${cumulativeUncompressedBytes} bytes) exceeds limit (${maxUncompressedBytes} bytes)`,
      );
    }

    const dataStart = offset + TAR_BLOCK_SIZE;
    const dataEnd = dataStart + size;
    const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    const nextOffset = dataStart + paddedSize;

    if (dataEnd > tarBytes.byteLength || nextOffset > tarBytes.byteLength) {
      throw new ArchiveSecurityError(
        'MALFORMED_TAR',
        `Truncated tar payload for "${rawPath}" (expected ${size} bytes at offset ${dataStart})`,
      );
    }

    const data = isDir ? new Uint8Array(0) : tarBytes.subarray(dataStart, dataEnd);
    if (relPosix) {
      validatedEntries.push({
        relPosix,
        isDir,
        mode,
        data,
      });
      if (validatedEntries.length > maxEntries) {
        throw new ArchiveSecurityError(
          'UNCOMPRESSED_LIMIT',
          `Archive entry count (${validatedEntries.length}) exceeds limit (${maxEntries})`,
        );
      }
      if (!isDir) {
        fileCount++;
      }
    }

    offset = nextOffset;
  }

  const contentHash = createHash('sha256').update(tarBytes).digest('hex');

  // Phase 2: Materialize validated entries into canonicalized destDir.
  mkdirSync(resolvedDest, { recursive: true });
  const realDest = realpathSync(resolvedDest);
  const isInsideRealDest = (candidate: string, allowEqual = false): boolean => {
    const rel = path.relative(realDest, candidate);
    if (rel === '') return allowEqual;
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };

  for (const entry of validatedEntries) {
    const segments = entry.relPosix.split('/');
    const targetPath = path.resolve(realDest, ...segments);

    if (!isInsideRealDest(targetPath, false)) {
      throw new ArchiveSecurityError(
        'PATH_TRAVERSAL',
        `Canonical target path escapes destination directory: "${entry.relPosix}"`,
      );
    }

    if (entry.isDir) {
      try {
        const existingDirStat = lstatSync(targetPath);
        if (existingDirStat.isSymbolicLink()) {
          throw new ArchiveSecurityError(
            'SYMLINK_FORBIDDEN',
            `Refusing to extract directory over existing symlink: "${entry.relPosix}"`,
          );
        }
        if (!existingDirStat.isDirectory()) {
          throw new ArchiveSecurityError(
            'PATH_TRAVERSAL',
            `Refusing to extract directory over existing non-directory: "${entry.relPosix}"`,
          );
        }
      } catch (err) {
        if (err instanceof ArchiveSecurityError) throw err;
        if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw err;
      }

      mkdirSync(targetPath, { recursive: true });
      const realEntryDir = realpathSync(targetPath);
      if (!isInsideRealDest(realEntryDir, true)) {
        throw new ArchiveSecurityError(
          'PATH_TRAVERSAL',
          `Canonical directory escapes destination: "${entry.relPosix}"`,
        );
      }
      continue;
    }

    const parentDir = path.dirname(targetPath);
    mkdirSync(parentDir, { recursive: true });
    const realParentDir = realpathSync(parentDir);
    if (!isInsideRealDest(realParentDir, true)) {
      throw new ArchiveSecurityError(
        'PATH_TRAVERSAL',
        `Canonical parent directory escapes destination: "${entry.relPosix}"`,
      );
    }

    try {
      const existingStat = lstatSync(targetPath);
      if (existingStat.isSymbolicLink()) {
        throw new ArchiveSecurityError(
          'SYMLINK_FORBIDDEN',
          `Refusing to overwrite existing symlink at "${entry.relPosix}"`,
        );
      }
      if (!existingStat.isFile()) {
        throw new ArchiveSecurityError(
          'PATH_TRAVERSAL',
          `Refusing to overwrite existing non-regular file at "${entry.relPosix}"`,
        );
      }
    } catch (err) {
      if (err instanceof ArchiveSecurityError) throw err;
      if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw err;
    }

    writeFileSync(targetPath, entry.data);
    chmodSync(targetPath, (entry.mode & 0o111) !== 0 ? 0o755 : 0o644);
  }

  return {
    fileCount,
    uncompressedBytes: cumulativeUncompressedBytes,
    contentHash,
  };
}
