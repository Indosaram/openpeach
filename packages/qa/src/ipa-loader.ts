/**
 * @openpeach/qa — Universal Arbitrary `.ipa` Archive Loader, Security Validator & Inspector
 *
 * Pure-Bun/TypeScript implementation (zero external npm dependencies, cross-platform):
 *  - Security-hardened ZIP Central Directory parser & extractor (zip-slip, symlink,
 *    max-entry, and decompression-bomb protection)
 *  - XML and Binary (`bplist00`) `Info.plist` parser
 *  - Thin & Fat/Universal Mach-O header parser (architectures, LC_BUILD_VERSION platform
 *    ios vs ios-simulator, LC_ENCRYPTION_INFO/_64 FairPlay DRM check, linked frameworks)
 *  - Universal iOS framework & payload detector (React Native plain-JS vs Hermes bytecode,
 *    Capacitor, Cordova, Flutter, Tauri, Native SwiftUI/UIKit)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

export const DEFAULT_IPA_MAX_ENTRIES = 50_000;
export const DEFAULT_IPA_MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MiB

export type IpaSecurityErrorCode =
  | 'ZIP_SLIP'
  | 'SYMLINK_NOT_ALLOWED'
  | 'MAX_ENTRIES_EXCEEDED'
  | 'MAX_UNCOMPRESSED_BYTES_EXCEEDED'
  | 'DECOMPRESSION_BOMB';

export class IpaSecurityError extends Error {
  readonly code: IpaSecurityErrorCode;
  readonly entryPath?: string;

  constructor(code: IpaSecurityErrorCode, message: string, entryPath?: string) {
    super(message);
    this.name = 'IpaSecurityError';
    this.code = code;
    this.entryPath = entryPath;
  }
}

export type IpaValidationErrorCode =
  | 'FILE_NOT_FOUND'
  | 'INVALID_ARCHIVE'
  | 'UNSUPPORTED_COMPRESSION'
  | 'MISSING_PAYLOAD'
  | 'MISSING_APP_BUNDLE'
  | 'MISSING_INFO_PLIST'
  | 'INVALID_INFO_PLIST';

export class IpaValidationError extends Error {
  readonly code: IpaValidationErrorCode;

  constructor(code: IpaValidationErrorCode, message: string) {
    super(message);
    this.name = 'IpaValidationError';
    this.code = code;
  }
}

export interface ZipEntryMeta {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  externalAttributes: number;
  isDirectory: boolean;
  isSymlink: boolean;
}

export interface ExtractIpaOptions {
  /** Override extraction directory (defaults to unique mkdtemp dir under os.tmpdir()). */
  extractDir?: string;
  maxEntries?: number;
  maxUncompressedBytes?: number;
}

export type MachOPlatform =
  | 'macos'
  | 'ios'
  | 'tvos'
  | 'watchos'
  | 'bridgeos'
  | 'maccatalyst'
  | 'ios-simulator'
  | 'tvos-simulator'
  | 'watchos-simulator'
  | 'visionos'
  | 'visionos-simulator'
  | 'unknown';

export interface MachOSliceInfo {
  architecture: string;
  cpuType: number;
  cpuSubType: number;
  is64Bit: boolean;
  platform: MachOPlatform;
  minOsVersion: string | null;
  sdkVersion: string | null;
  isEncrypted: boolean;
  cryptId: number;
  linkedDylibs: string[];
}

export interface MachOInspection {
  executablePath: string;
  fileSizeBytes: number;
  isFat: boolean;
  slices: MachOSliceInfo[];
  architectures: string[];
  platforms: MachOPlatform[];
  isEncrypted: boolean;
  isSimulatorCompatible: boolean;
  isDeviceOnly: boolean;
  linkedFrameworks: string[];
}

export type IpaFrameworkKind =
  | 'react-native'
  | 'capacitor'
  | 'cordova'
  | 'flutter'
  | 'compose-multiplatform'
  | 'tauri'
  | 'native-swiftui'
  | 'native-uikit'
  | 'unknown';

export type RnBundleFormat = 'plain-js' | 'hermes-bytecode' | 'none';

export interface HermesBytecodeInfo {
  version: number;
  sourceHash: string;
  fileLength: number;
  functionCount: number;
  stringCount: number;
  cjsModuleCount: number;
}

export interface AssetsCarInfo {
  fileSizeBytes: number;
  isValidBomStore: boolean;
  assetCount: number;
  sampleAssetNames: string[];
  inspectedWithAssetUtil: boolean;
}

export interface IpaMetadata {
  bundleId: string | null;
  bundleName: string | null;
  displayName: string | null;
  version: string | null;
  buildVersion: string | null;
  executableName: string | null;
  minimumOSVersion: string | null;
  supportedPlatforms: string[];
  launchStoryboardName: string | null;
  urlSchemes: string[];
  deviceFamilies: number[];
  rawInfoPlist: Record<string, unknown>;
}

export interface IpaPayloadInfo {
  framework: IpaFrameworkKind;
  frameworkConfidence: 'high' | 'medium' | 'low';
  frameworkSignals: string[];
  rnJsBundlePath: string | null;
  rnBundleFormat: RnBundleFormat;
  hermesInfo: HermesBytecodeInfo | null;
  webBundleDir: string | null;
  webEntryHtmlPath: string | null;
  capacitorConfigPath: string | null;
  flutterAssetsDir: string | null;
  appIcons: string[];
  launchStoryboardPath: string | null;
  hasAssetsCar: boolean;
  assetsCarInfo: AssetsCarInfo | null;
  hasCodeSignature: boolean;
  hasMobileProvision: boolean;
  embeddedFrameworks: string[];
}

export interface IpaInspection {
  ipaPath: string;
  archiveSizeBytes: number;
  entryCount: number;
  uncompressedBytes: number;
  appBundleName: string;
  appBundleRelPath: string;
  metadata: IpaMetadata;
  machO: MachOInspection | null;
  payload: IpaPayloadInfo;
}

export interface ExtractedIpaHandle {
  ipaPath: string;
  extractDir: string;
  appBundleDir: string;
  inspection: IpaInspection;
  cleanup(): void;
}

// ============================================================================
// Pure-TS Security-Hardened ZIP Reader & Writer
// ============================================================================

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Validates that a ZIP entry name cannot escape the target extraction root.
 */
export function validateSafeZipEntryPath(entryName: string): string {
  if (!entryName || entryName.includes('\0')) {
    throw new IpaSecurityError('ZIP_SLIP', `Invalid or null-byte entry path: "${entryName}"`, entryName);
  }
  const normalizedSlashes = entryName.replace(/\\/g, '/');
  if (normalizedSlashes.startsWith('/') || /^[a-zA-Z]:/.test(normalizedSlashes)) {
    throw new IpaSecurityError('ZIP_SLIP', `Absolute path not allowed in .ipa: "${entryName}"`, entryName);
  }
  const segments = normalizedSlashes.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new IpaSecurityError('ZIP_SLIP', `Path traversal ("..") not allowed in .ipa: "${entryName}"`, entryName);
    }
  }
  return normalizedSlashes;
}

function findEocdOffset(buf: Buffer): number {
  // EOCD is at least 22 bytes; comment length max is 65535 bytes.
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let pos = buf.length - 22; pos >= minOffset; pos--) {
    if (buf.readUInt32LE(pos) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        return pos;
      }
    }
  }
  return -1;
}

export function listZipEntries(buf: Buffer, maxEntries = DEFAULT_IPA_MAX_ENTRIES): ZipEntryMeta[] {
  if (buf.length < 22) {
    throw new IpaValidationError('INVALID_ARCHIVE', 'Archive is too small to be a valid ZIP/.ipa file.');
  }
  const eocdOffset = findEocdOffset(buf);
  if (eocdOffset < 0) {
    throw new IpaValidationError('INVALID_ARCHIVE', 'Missing ZIP End-of-Central-Directory signature.');
  }

  const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50;
  const SIG_ZIP64_EOCD = 0x06064b50;

  let totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdSize = buf.readUInt32LE(eocdOffset + 12);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (
    (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdOffset >= 20 &&
    buf.readUInt32LE(eocdOffset - 20) === SIG_ZIP64_EOCD_LOCATOR
  ) {
    const zip64EocdOffset = Number(buf.readBigUInt64LE(eocdOffset - 12));
    if (
      zip64EocdOffset >= 0 &&
      zip64EocdOffset + 56 <= buf.length &&
      buf.readUInt32LE(zip64EocdOffset) === SIG_ZIP64_EOCD
    ) {
      if (totalEntries === 0xffff) totalEntries = Number(buf.readBigUInt64LE(zip64EocdOffset + 32));
      if (cdSize === 0xffffffff) cdSize = Number(buf.readBigUInt64LE(zip64EocdOffset + 40));
      if (cdOffset === 0xffffffff) cdOffset = Number(buf.readBigUInt64LE(zip64EocdOffset + 48));
    }
  }

  if (totalEntries > maxEntries) {
    throw new IpaSecurityError(
      'MAX_ENTRIES_EXCEEDED',
      `Archive contains ${totalEntries} entries, exceeding security limit of ${maxEntries}.`
    );
  }
  if (cdOffset + cdSize > buf.length) {
    throw new IpaValidationError('INVALID_ARCHIVE', 'ZIP Central Directory bounds exceed archive size.');
  }

  const entries: ZipEntryMeta[] = [];
  let cursor = cdOffset;
  const end = cdOffset + cdSize;

  while (cursor < end) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== SIG_CENTRAL_DIR_HEADER) {
      throw new IpaValidationError('INVALID_ARCHIVE', `Corrupt ZIP Central Directory header at offset ${cursor}.`);
    }
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    let compressedSize = buf.readUInt32LE(cursor + 20);
    let uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttributes = buf.readUInt32LE(cursor + 38);
    let localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > buf.length) {
      throw new IpaValidationError('INVALID_ARCHIVE', 'ZIP Central Directory entry extends past EOF.');
    }
    if (
      extraLen >= 4 &&
      (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff)
    ) {
      let exPos = nameEnd;
      const exEnd = nameEnd + extraLen;
      while (exPos + 4 <= exEnd) {
        const headerId = buf.readUInt16LE(exPos);
        const dataSize = buf.readUInt16LE(exPos + 2);
        const dataStart = exPos + 4;
        if (headerId === 0x0001 && dataStart + dataSize <= exEnd) {
          let fieldPos = dataStart;
          if (uncompressedSize === 0xffffffff && fieldPos + 8 <= dataStart + dataSize) {
            uncompressedSize = Number(buf.readBigUInt64LE(fieldPos));
            fieldPos += 8;
          }
          if (compressedSize === 0xffffffff && fieldPos + 8 <= dataStart + dataSize) {
            compressedSize = Number(buf.readBigUInt64LE(fieldPos));
            fieldPos += 8;
          }
          if (localHeaderOffset === 0xffffffff && fieldPos + 8 <= dataStart + dataSize) {
            localHeaderOffset = Number(buf.readBigUInt64LE(fieldPos));
          }
          break;
        }
        exPos = dataStart + dataSize;
      }
    }
    const name = buf.subarray(nameStart, nameEnd).toString('utf8');
    const posixMode = (externalAttributes >>> 16) & 0o170000;
    const isSymlink = posixMode === 0o120000;
    const isDirectory = name.endsWith('/') || posixMode === 0o040000;

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      externalAttributes,
      isDirectory,
      isSymlink,
    });

    if (entries.length > maxEntries) {
      throw new IpaSecurityError(
        'MAX_ENTRIES_EXCEEDED',
        `Archive entry count exceeded security limit of ${maxEntries}.`
      );
    }

    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

export function readZipEntryData(buf: Buffer, entry: ZipEntryMeta, remainingBudget: number): Buffer {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== SIG_LOCAL_FILE_HEADER) {
    throw new IpaValidationError(
      'INVALID_ARCHIVE',
      `Invalid local file header for entry "${entry.name}" at offset ${lh}.`
    );
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new IpaValidationError(
      'INVALID_ARCHIVE',
      `Compressed payload for "${entry.name}" extends past archive EOF.`
    );
  }
  const raw = buf.subarray(dataStart, dataEnd);
  return decompressZipPayload(raw, entry, remainingBudget);
}

/**
 * Reads a single ZIP entry directly from disk using its central-directory offset,
 * avoiding pinning the entire archive buffer in memory across calls.
 */
export function readZipEntryDataFromFile(
  filePath: string,
  entry: ZipEntryMeta,
  remainingBudget: number
): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const headerBuf = Buffer.alloc(30);
    const headerRead = fs.readSync(fd, headerBuf, 0, 30, entry.localHeaderOffset);
    if (headerRead < 30 || headerBuf.readUInt32LE(0) !== SIG_LOCAL_FILE_HEADER) {
      throw new IpaValidationError(
        'INVALID_ARCHIVE',
        `Invalid local file header for entry "${entry.name}" at offset ${entry.localHeaderOffset}.`
      );
    }
    const nameLen = headerBuf.readUInt16LE(26);
    const extraLen = headerBuf.readUInt16LE(28);
    const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
    const raw = Buffer.alloc(entry.compressedSize);
    let totalRead = 0;
    while (totalRead < entry.compressedSize) {
      const n = fs.readSync(fd, raw, totalRead, entry.compressedSize - totalRead, dataStart + totalRead);
      if (n <= 0) {
        throw new IpaValidationError(
          'INVALID_ARCHIVE',
          `Compressed payload for "${entry.name}" extends past archive EOF.`
        );
      }
      totalRead += n;
    }
    return decompressZipPayload(raw, entry, remainingBudget);
  } finally {
    fs.closeSync(fd);
  }
}

function decompressZipPayload(raw: Buffer, entry: ZipEntryMeta, remainingBudget: number): Buffer {
  if (entry.compressionMethod === 0) {
    if (raw.length > remainingBudget) {
      throw new IpaSecurityError(
        'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
        `Uncompressed size exceeded security budget while extracting "${entry.name}".`,
        entry.name
      );
    }
    return raw;
  }
  if (entry.compressionMethod === 8) {
    let inflated: Buffer;
    try {
      inflated = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(remainingBudget, 1) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/maxOutputLength|Cannot create a Buffer|output length/i.test(msg)) {
        throw new IpaSecurityError(
          'DECOMPRESSION_BOMB',
          `Decompression limit exceeded while inflating "${entry.name}".`,
          entry.name
        );
      }
      throw new IpaValidationError(
        'INVALID_ARCHIVE',
        `Failed to inflate "${entry.name}": ${msg}`
      );
    }
    if (inflated.length > remainingBudget) {
      throw new IpaSecurityError(
        'DECOMPRESSION_BOMB',
        `Inflated payload for "${entry.name}" (${inflated.length} bytes) exceeded remaining budget.`,
        entry.name
      );
    }
    return inflated;
  }
  throw new IpaValidationError(
    'UNSUPPORTED_COMPRESSION',
    `Unsupported ZIP compression method ${entry.compressionMethod} for "${entry.name}".`
  );
}

/**
 * Pure-TS ZIP builder (useful for creating test `.ipa` bundles without relying on external `zip` binary).
 */
export function createZipArchive(
  files: Record<string, Uint8Array | string>,
  options: { compress?: boolean } = {}
): Uint8Array {
  const compress = options.compress ?? true;
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;
  let count = 0;

  for (const [rawName, content] of Object.entries(files)) {
    const name = rawName.replace(/\\/g, '/');
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const isDir = name.endsWith('/');
    const method = !isDir && compress && dataBuf.length > 0 ? 8 : 0;
    const payload = method === 8 ? zlib.deflateRawSync(dataBuf) : dataBuf;
    const checksum = crc32(dataBuf);

    // Local file header (30 bytes + name + payload)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(checksum, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localChunks.push(lh, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4); // UNIX + version 2.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    const posixMode = isDir ? 0o040755 : 0o100644;
    cd.writeUInt32LE((posixMode << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);

    centralChunks.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + payload.length;
    count += 1;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localChunks, centralBuf, eocd]));
}

// ============================================================================
// Pure-TS XML & Binary (`bplist00`) Info.plist Parser
// ============================================================================

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function parseXmlPlist(xmlText: string): unknown {
  // Strip XML declarations, DOCTYPE, and comments
  const cleaned = xmlText
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const plistMatch = cleaned.match(/<plist\b[^>]*>([\s\S]*?)<\/plist>/i);
  const body = plistMatch ? plistMatch[1]! : cleaned;

  let idx = 0;

  function skipWs(): void {
    while (idx < body.length && /\s/.test(body[idx]!)) idx++;
  }

  function parseValue(depth: number): unknown {
    if (depth > 64) {
      throw new IpaValidationError('INVALID_INFO_PLIST', 'XML plist nesting depth exceeded.');
    }
    skipWs();
    if (idx >= body.length || body[idx] !== '<') return null;

    const tagClose = body.indexOf('>', idx);
    if (tagClose === -1) {
      throw new IpaValidationError('INVALID_INFO_PLIST', 'Unterminated XML tag in Info.plist.');
    }
    const rawTag = body.slice(idx + 1, tagClose).trim();
    const selfClosing = rawTag.endsWith('/');
    const tagName = (selfClosing ? rawTag.slice(0, -1) : rawTag).trim().split(/\s+/)[0]!;
    idx = tagClose + 1;

    if (tagName === 'true') return true;
    if (tagName === 'false') return false;
    if (selfClosing) {
      if (tagName === 'dict') return {};
      if (tagName === 'array') return [];
      if (tagName === 'string' || tagName === 'data' || tagName === 'date') return '';
      return null;
    }

    if (tagName === 'dict') {
      const obj: Record<string, unknown> = {};
      while (idx < body.length) {
        skipWs();
        if (body.startsWith('</dict>', idx)) {
          idx += '</dict>'.length;
          break;
        }
        if (!body.startsWith('<key>', idx)) {
          // Unexpected token; advance safely to avoid infinite loop
          const nextLt = body.indexOf('<', idx + 1);
          if (nextLt === -1) break;
          idx = nextLt;
          continue;
        }
        const keyEnd = body.indexOf('</key>', idx + 5);
        if (keyEnd === -1) {
          throw new IpaValidationError('INVALID_INFO_PLIST', 'Unterminated <key> in XML Info.plist.');
        }
        const key = decodeXmlEntities(body.slice(idx + 5, keyEnd));
        idx = keyEnd + '</key>'.length;
        obj[key] = parseValue(depth + 1);
      }
      return obj;
    }

    if (tagName === 'array') {
      const arr: unknown[] = [];
      while (idx < body.length) {
        skipWs();
        if (body.startsWith('</array>', idx)) {
          idx += '</array>'.length;
          break;
        }
        arr.push(parseValue(depth + 1));
      }
      return arr;
    }

    const closeTag = `</${tagName}>`;
    const endIdx = body.indexOf(closeTag, idx);
    if (endIdx === -1) {
      throw new IpaValidationError('INVALID_INFO_PLIST', `Missing closing tag ${closeTag} in XML Info.plist.`);
    }
    const inner = body.slice(idx, endIdx);
    idx = endIdx + closeTag.length;

    if (tagName === 'string' || tagName === 'date') {
      return decodeXmlEntities(inner);
    }
    if (tagName === 'integer') {
      const n = Number(inner.trim());
      return Number.isFinite(n) ? n : inner.trim();
    }
    if (tagName === 'real') {
      const n = Number(inner.trim());
      return Number.isFinite(n) ? n : inner.trim();
    }
    if (tagName === 'data') {
      return inner.replace(/\s+/g, '');
    }
    return decodeXmlEntities(inner);
  }

  return parseValue(0);
}

function readUIntBE(buf: Buffer, offset: number, byteLength: number): number {
  let val = 0;
  for (let i = 0; i < byteLength; i++) {
    val = val * 256 + buf[offset + i]!;
  }
  return val;
}

function readBigIntBE(buf: Buffer, offset: number, byteLength: number): bigint {
  let val = 0n;
  for (let i = 0; i < byteLength; i++) {
    val = (val << 8n) | BigInt(buf[offset + i]!);
  }
  return val;
}

function parseBinaryPlist(buf: Buffer): unknown {
  if (buf.length < 40) {
    throw new IpaValidationError('INVALID_INFO_PLIST', 'Binary plist is too short.');
  }
  const trailerOffset = buf.length - 32;
  const offsetIntSize = buf[trailerOffset + 6]!;
  const objectRefSize = buf[trailerOffset + 7]!;
  const numObjects = Number(buf.readBigUInt64BE(trailerOffset + 8));
  const topObject = Number(buf.readBigUInt64BE(trailerOffset + 16));
  const offsetTableOffset = Number(buf.readBigUInt64BE(trailerOffset + 24));

  if (
    offsetIntSize < 1 ||
    offsetIntSize > 8 ||
    objectRefSize < 1 ||
    objectRefSize > 8 ||
    numObjects <= 0 ||
    topObject >= numObjects ||
    offsetTableOffset + numObjects * offsetIntSize > trailerOffset
  ) {
    throw new IpaValidationError('INVALID_INFO_PLIST', 'Invalid binary plist trailer.');
  }

  const offsets = new Array<number>(numObjects);
  for (let i = 0; i < numObjects; i++) {
    offsets[i] = readUIntBE(buf, offsetTableOffset + i * offsetIntSize, offsetIntSize);
  }

  function readLengthAndCursor(objOffset: number, lowNibble: number): { length: number; cursor: number } {
    if (lowNibble !== 0x0f) {
      return { length: lowNibble, cursor: objOffset + 1 };
    }
    const intMarker = buf[objOffset + 1]!;
    if ((intMarker & 0xf0) !== 0x10) {
      throw new IpaValidationError('INVALID_INFO_PLIST', 'Expected int length marker in bplist00.');
    }
    const byteCount = 1 << (intMarker & 0x0f);
    const length = readUIntBE(buf, objOffset + 2, byteCount);
    return { length, cursor: objOffset + 2 + byteCount };
  }

  function parseObject(objIndex: number, depth: number): unknown {
    if (depth > 64) {
      throw new IpaValidationError('INVALID_INFO_PLIST', 'Binary plist recursion depth exceeded.');
    }
    if (objIndex < 0 || objIndex >= numObjects) {
      throw new IpaValidationError('INVALID_INFO_PLIST', `Binary plist object index out of range: ${objIndex}`);
    }
    const off = offsets[objIndex]!;
    if (off >= buf.length) {
      throw new IpaValidationError('INVALID_INFO_PLIST', `Binary plist object offset out of range: ${off}`);
    }
    const marker = buf[off]!;
    const high = (marker & 0xf0) >>> 4;
    const low = marker & 0x0f;

    switch (high) {
      case 0x0: {
        if (low === 0x00) return null;
        if (low === 0x08) return false;
        if (low === 0x09) return true;
        return null;
      }
      case 0x1: {
        const byteCount = 1 << low;
        if (byteCount <= 6) {
          return readUIntBE(buf, off + 1, byteCount);
        }
        if (byteCount === 8) {
          const big = buf.readBigInt64BE(off + 1);
          return big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)
            ? Number(big)
            : big.toString();
        }
        return readBigIntBE(buf, off + 1, byteCount).toString();
      }
      case 0x2: {
        const byteCount = 1 << low;
        if (byteCount === 4) return buf.readFloatBE(off + 1);
        if (byteCount === 8) return buf.readDoubleBE(off + 1);
        return 0;
      }
      case 0x3: {
        // Apple Core Data epoch: 2001-01-01T00:00:00Z
        const secs = buf.readDoubleBE(off + 1);
        return new Date((secs + 978307200) * 1000).toISOString();
      }
      case 0x4: {
        const { length, cursor } = readLengthAndCursor(off, low);
        return buf.subarray(cursor, cursor + length).toString('base64');
      }
      case 0x5: {
        // ASCII string
        const { length, cursor } = readLengthAndCursor(off, low);
        return buf.subarray(cursor, cursor + length).toString('latin1');
      }
      case 0x6: {
        // UTF-16BE string
        const { length, cursor } = readLengthAndCursor(off, low);
        const bytes = buf.subarray(cursor, cursor + length * 2);
        let str = '';
        for (let i = 0; i < bytes.length; i += 2) {
          str += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
        }
        return str;
      }
      case 0x8: {
        // UID
        const byteCount = low + 1;
        return { CF$UID: readUIntBE(buf, off + 1, byteCount) };
      }
      case 0xa:
      case 0xc: {
        // Array or Set
        const { length, cursor } = readLengthAndCursor(off, low);
        const out: unknown[] = [];
        for (let i = 0; i < length; i++) {
          const ref = readUIntBE(buf, cursor + i * objectRefSize, objectRefSize);
          out.push(parseObject(ref, depth + 1));
        }
        return out;
      }
      case 0xd: {
        // Dictionary
        const { length, cursor } = readLengthAndCursor(off, low);
        const obj: Record<string, unknown> = {};
        const valBase = cursor + length * objectRefSize;
        for (let i = 0; i < length; i++) {
          const keyRef = readUIntBE(buf, cursor + i * objectRefSize, objectRefSize);
          const valRef = readUIntBE(buf, valBase + i * objectRefSize, objectRefSize);
          const key = String(parseObject(keyRef, depth + 1));
          obj[key] = parseObject(valRef, depth + 1);
        }
        return obj;
      }
      default:
        return null;
    }
  }

  return parseObject(topObject, 0);
}

/**
 * Parses either a binary (`bplist00`) or XML Apple `.plist` buffer into a plain JS object.
 */
export function parsePlistBuffer(buf: Buffer): Record<string, unknown> {
  if (buf.length >= 8 && buf.subarray(0, 6).toString('ascii') === 'bplist') {
    const parsed = parseBinaryPlist(buf);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    throw new IpaValidationError('INVALID_INFO_PLIST', 'Binary Info.plist root object is not a dictionary.');
  }
  const text = buf.toString('utf8');
  if (!text.includes('<plist') && !text.includes('<dict')) {
    throw new IpaValidationError('INVALID_INFO_PLIST', 'Info.plist is neither bplist00 nor valid XML plist.');
  }
  const parsed = parseXmlPlist(text);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  throw new IpaValidationError('INVALID_INFO_PLIST', 'XML Info.plist root object is not a dictionary.');
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

function extractMetadataFromPlist(plist: Record<string, unknown>): IpaMetadata {
  const supportedPlatforms = Array.isArray(plist.CFBundleSupportedPlatforms)
    ? plist.CFBundleSupportedPlatforms.filter((x): x is string => typeof x === 'string')
    : [];

  const urlSchemes: string[] = [];
  if (Array.isArray(plist.CFBundleURLTypes)) {
    for (const entry of plist.CFBundleURLTypes) {
      if (entry && typeof entry === 'object' && Array.isArray((entry as Record<string, unknown>).CFBundleURLSchemes)) {
        for (const s of (entry as Record<string, unknown>).CFBundleURLSchemes as unknown[]) {
          if (typeof s === 'string' && s.trim()) urlSchemes.push(s.trim());
        }
      }
    }
  }

  const deviceFamilies = Array.isArray(plist.UIDeviceFamily)
    ? plist.UIDeviceFamily.filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
    : [];

  return {
    bundleId: asString(plist.CFBundleIdentifier),
    bundleName: asString(plist.CFBundleName),
    displayName: asString(plist.CFBundleDisplayName) ?? asString(plist.CFBundleName),
    version: asString(plist.CFBundleShortVersionString),
    buildVersion: asString(plist.CFBundleVersion),
    executableName: asString(plist.CFBundleExecutable),
    minimumOSVersion: asString(plist.MinimumOSVersion),
    supportedPlatforms,
    launchStoryboardName: asString(plist.UILaunchStoryboardName),
    urlSchemes,
    deviceFamilies,
    rawInfoPlist: plist,
  };
}

// ============================================================================
// Pure-TS Mach-O Binary Inspector (Thin 32/64 & Fat/Universal)
// ============================================================================

const MH_MAGIC = 0xfeedface;
const MH_CIGAM = 0xcefaedfe;
const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM_64 = 0xcffaedfe;
const FAT_MAGIC = 0xcafebabe;
const FAT_CIGAM = 0xbebafeca;
const FAT_MAGIC_64 = 0xcafebabf;
const FAT_CIGAM_64 = 0xbfbafeca;

const LC_LOAD_DYLIB = 0x0c;
const LC_LOAD_WEAK_DYLIB = 0x80000018;
const LC_REEXPORT_DYLIB = 0x8000001f;
const LC_ENCRYPTION_INFO = 0x21;
const LC_ENCRYPTION_INFO_64 = 0x2c;
const LC_VERSION_MIN_IPHONEOS = 0x25;
const LC_BUILD_VERSION = 0x32;

function cpuTypeToArch(cpuType: number): string {
  switch (cpuType) {
    case 0x0100000c:
      return 'arm64';
    case 0x01000007:
      return 'x86_64';
    case 0x0000000c:
      return 'arm';
    case 0x00000007:
      return 'i386';
    default:
      return `cpu-0x${(cpuType >>> 0).toString(16)}`;
  }
}

function buildVersionPlatformToName(platformId: number): MachOPlatform {
  switch (platformId) {
    case 1:
      return 'macos';
    case 2:
      return 'ios';
    case 3:
      return 'tvos';
    case 4:
      return 'watchos';
    case 5:
      return 'bridgeos';
    case 6:
      return 'maccatalyst';
    case 7:
      return 'ios-simulator';
    case 8:
      return 'tvos-simulator';
    case 9:
      return 'watchos-simulator';
    case 11:
      return 'visionos';
    case 12:
      return 'visionos-simulator';
    default:
      return 'unknown';
  }
}

function decodePackedVersion(raw: number): string {
  const major = (raw >>> 16) & 0xffff;
  const minor = (raw >>> 8) & 0xff;
  const patch = raw & 0xff;
  return patch > 0 ? `${major}.${minor}.${patch}` : `${major}.${minor}`;
}

function parseMachOSlice(buf: Buffer, baseOffset: number): MachOSliceInfo | null {
  if (baseOffset + 28 > buf.length) return null;
  const magicLE = buf.readUInt32LE(baseOffset);
  let is64Bit = false;
  let littleEndian = true;

  if (magicLE === MH_MAGIC_64) {
    is64Bit = true;
    littleEndian = true;
  } else if (magicLE === MH_CIGAM_64) {
    is64Bit = true;
    littleEndian = false;
  } else if (magicLE === MH_MAGIC) {
    is64Bit = false;
    littleEndian = true;
  } else if (magicLE === MH_CIGAM) {
    is64Bit = false;
    littleEndian = false;
  } else {
    return null;
  }

  const headerSize = is64Bit ? 32 : 28;
  if (baseOffset + headerSize > buf.length) return null;

  const readU32 = (off: number) => (littleEndian ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  const cpuType = readU32(baseOffset + 4);
  const cpuSubType = readU32(baseOffset + 8);
  const ncmds = readU32(baseOffset + 16);
  const sizeofcmds = readU32(baseOffset + 20);
  const architecture = cpuTypeToArch(cpuType);

  let platform: MachOPlatform = 'unknown';
  let minOsVersion: string | null = null;
  let sdkVersion: string | null = null;
  let cryptId = 0;
  const linkedDylibs: string[] = [];

  let cursor = baseOffset + headerSize;
  const cmdEnd = Math.min(buf.length, cursor + sizeofcmds);

  for (let i = 0; i < ncmds && cursor + 8 <= cmdEnd; i++) {
    const cmd = readU32(cursor);
    const cmdsize = readU32(cursor + 4);
    if (cmdsize < 8 || cursor + cmdsize > cmdEnd) break;

    if (cmd === LC_BUILD_VERSION && cmdsize >= 24) {
      const platId = readU32(cursor + 8);
      platform = buildVersionPlatformToName(platId);
      minOsVersion = decodePackedVersion(readU32(cursor + 12));
      sdkVersion = decodePackedVersion(readU32(cursor + 16));
    } else if (cmd === LC_VERSION_MIN_IPHONEOS && cmdsize >= 16 && platform === 'unknown') {
      platform = architecture === 'x86_64' || architecture === 'i386' ? 'ios-simulator' : 'ios';
      minOsVersion = decodePackedVersion(readU32(cursor + 8));
      sdkVersion = decodePackedVersion(readU32(cursor + 12));
    } else if ((cmd === LC_ENCRYPTION_INFO || cmd === LC_ENCRYPTION_INFO_64) && cmdsize >= 20) {
      cryptId = readU32(cursor + 16);
    } else if (
      (cmd === LC_LOAD_DYLIB || cmd === LC_LOAD_WEAK_DYLIB || cmd === LC_REEXPORT_DYLIB) &&
      cmdsize >= 24
    ) {
      const strOffset = readU32(cursor + 8);
      if (strOffset < cmdsize) {
        const strStart = cursor + strOffset;
        const maxEnd = cursor + cmdsize;
        let strEnd = strStart;
        while (strEnd < maxEnd && buf[strEnd] !== 0) strEnd++;
        const dylibPath = buf.subarray(strStart, strEnd).toString('utf8');
        if (dylibPath) linkedDylibs.push(dylibPath);
      }
    }

    cursor += cmdsize;
  }

  return {
    architecture,
    cpuType,
    cpuSubType,
    is64Bit,
    platform,
    minOsVersion,
    sdkVersion,
    isEncrypted: cryptId !== 0,
    cryptId,
    linkedDylibs,
  };
}

function extractFrameworkName(dylibPath: string): string | null {
  const m = dylibPath.match(/\/([^/]+)\.framework\//);
  if (m) return m[1]!;
  const base = path.basename(dylibPath);
  return base || null;
}

export function inspectMachOBuffer(buf: Buffer, executablePath: string): MachOInspection | null {
  if (buf.length < 28) return null;
  const magicBE = buf.readUInt32BE(0);
  const slices: MachOSliceInfo[] = [];
  let isFat = false;

  if (magicBE === FAT_MAGIC || magicBE === FAT_CIGAM) {
    isFat = true;
    const isBE = magicBE === FAT_MAGIC;
    const readU32 = (off: number) => (isBE ? buf.readUInt32BE(off) : buf.readUInt32LE(off));
    const nfatArch = readU32(4);
    for (let i = 0; i < nfatArch && 8 + (i + 1) * 20 <= buf.length; i++) {
      const archOffset = readU32(8 + i * 20 + 8);
      const slice = parseMachOSlice(buf, archOffset);
      if (slice) slices.push(slice);
    }
  } else if (magicBE === FAT_MAGIC_64 || magicBE === FAT_CIGAM_64) {
    isFat = true;
    const isBE = magicBE === FAT_MAGIC_64;
    const readU32 = (off: number) => (isBE ? buf.readUInt32BE(off) : buf.readUInt32LE(off));
    const readU64 = (off: number) => Number(isBE ? buf.readBigUInt64BE(off) : buf.readBigUInt64LE(off));
    const nfatArch = readU32(4);
    for (let i = 0; i < nfatArch && 8 + (i + 1) * 32 <= buf.length; i++) {
      const archOffset = readU64(8 + i * 32 + 8);
      const slice = parseMachOSlice(buf, archOffset);
      if (slice) slices.push(slice);
    }
  } else {
    const slice = parseMachOSlice(buf, 0);
    if (slice) slices.push(slice);
  }

  if (slices.length === 0) return null;

  const architectures = Array.from(new Set(slices.map((s) => s.architecture)));
  const platforms = Array.from(new Set(slices.map((s) => s.platform)));
  const isEncrypted = slices.some((s) => s.isEncrypted);
  const isSimulatorCompatible = slices.some(
    (s) => s.platform === 'ios-simulator' || s.architecture === 'x86_64'
  );
  const isDeviceOnly = !isSimulatorCompatible && slices.some((s) => s.platform === 'ios');

  const fwSet = new Set<string>();
  for (const s of slices) {
    for (const dylib of s.linkedDylibs) {
      const fw = extractFrameworkName(dylib);
      if (fw) fwSet.add(fw);
    }
  }

  return {
    executablePath,
    fileSizeBytes: buf.length,
    isFat,
    slices,
    architectures,
    platforms,
    isEncrypted,
    isSimulatorCompatible,
    isDeviceOnly,
    linkedFrameworks: Array.from(fwSet).sort(),
  };
}

// ============================================================================
// Framework & Payload Detection
// ============================================================================

const HERMES_MAGIC = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f]);

/**
 * Parses the Hermes `.hbc` bytecode header (v74..v96+).
 */
export function parseHermesBytecodeHeader(buf: Buffer): HermesBytecodeInfo | null {
  if (buf.length < 76 || !buf.subarray(0, 8).equals(HERMES_MAGIC)) {
    return null;
  }
  const version = buf.readUInt32LE(8);
  const sourceHash = buf.subarray(12, 32).toString('hex');
  const fileLength = buf.readUInt32LE(32);
  const functionCount = buf.readUInt32LE(40);
  const stringCount = buf.readUInt32LE(52);
  const cjsModuleCount = buf.readUInt32LE(72);
  return {
    version,
    sourceHash,
    fileLength,
    functionCount,
    stringCount,
    cjsModuleCount,
  };
}

/**
 * Converts an Apple CgBI-crushed PNG (common in Xcode `.ipa` `AppIcon*.png`) into a
 * standard RGBA/RGB PNG readable by CanvasKit/Skia and all standard PNG decoders.
 * Standard PNGs are returned unchanged; non-PNG buffers return null.
 */
export function decrushCgbiPng(buf: Buffer): Buffer | null {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return null;
  }
  const firstType = buf.subarray(12, 16).toString('ascii');
  if (firstType !== 'CgBI') {
    return buf;
  }

  let cursor = 8;
  let ihdrData: Buffer | null = null;
  const idatChunks: Buffer[] = [];

  while (cursor + 12 <= buf.length) {
    const length = buf.readUInt32BE(cursor);
    const type = buf.subarray(cursor + 4, cursor + 8).toString('ascii');
    const dataStart = cursor + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      ihdrData = Buffer.from(data);
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    cursor = dataEnd + 4;
  }

  if (!ihdrData || ihdrData.length < 13 || idatChunks.length === 0) {
    return null;
  }

  const width = ihdrData.readUInt32BE(0);
  const height = ihdrData.readUInt32BE(4);
  const bitDepth = ihdrData[8]!;
  const colorType = ihdrData[9]!;
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    return null;
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  let inflated: Buffer;
  try {
    inflated = zlib.inflateRawSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }
  if (inflated.length < height * (1 + stride)) {
    return null;
  }

  // Unfilter PNG scanlines (0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth)
  const raw = Buffer.alloc(height * stride);
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (1 + stride)]!;
    const srcRow = y * (1 + stride) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const filt = inflated[srcRow + x]!;
      const left = x >= bpp ? raw[dstRow + x - bpp]! : 0;
      const up = y > 0 ? raw[dstRow - stride + x]! : 0;
      const upLeft = y > 0 && x >= bpp ? raw[dstRow - stride + x - bpp]! : 0;
      let val = filt;
      if (filter === 1) val = (filt + left) & 0xff;
      else if (filter === 2) val = (filt + up) & 0xff;
      else if (filter === 3) val = (filt + ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) val = (filt + paeth(left, up, upLeft)) & 0xff;
      raw[dstRow + x] = val;
    }
  }

  // Convert BGRA (premultiplied) -> RGBA (straight), or BGR -> RGB, with filter byte 0 per row
  const outScanlines = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    outScanlines[y * (1 + stride)] = 0;
    const srcRow = y * stride;
    const dstRow = y * (1 + stride) + 1;
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * bpp;
      const di = dstRow + x * bpp;
      const b = raw[si]!;
      const g = raw[si + 1]!;
      const r = raw[si + 2]!;
      if (bpp === 4) {
        const a = raw[si + 3]!;
        if (a === 0) {
          outScanlines[di] = 0;
          outScanlines[di + 1] = 0;
          outScanlines[di + 2] = 0;
          outScanlines[di + 3] = 0;
        } else if (a === 255) {
          outScanlines[di] = r;
          outScanlines[di + 1] = g;
          outScanlines[di + 2] = b;
          outScanlines[di + 3] = 255;
        } else {
          outScanlines[di] = Math.min(255, Math.round((r * 255) / a));
          outScanlines[di + 1] = Math.min(255, Math.round((g * 255) / a));
          outScanlines[di + 2] = Math.min(255, Math.round((b * 255) / a));
          outScanlines[di + 3] = a;
        }
      } else {
        outScanlines[di] = r;
        outScanlines[di + 1] = g;
        outScanlines[di + 2] = b;
      }
    }
  }

  const makeChunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const recompressed = zlib.deflateSync(outScanlines);
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdrData),
    makeChunk('IDAT', recompressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Inspects an Apple `Assets.car` compiled asset catalog (BOMStore header check +
 * optional `assetutil --info` rendition listing on macOS).
 */
export function inspectAssetsCar(assetsCarPath: string): AssetsCarInfo | null {
  if (!fs.existsSync(assetsCarPath) || !fs.statSync(assetsCarPath).isFile()) {
    return null;
  }
  const stat = fs.statSync(assetsCarPath);
  const fd = fs.openSync(assetsCarPath, 'r');
  const head = Buffer.alloc(8);
  const n = fs.readSync(fd, head, 0, 8, 0);
  fs.closeSync(fd);
  const isValidBomStore = n === 8 && head.toString('ascii') === 'BOMStore';

  let assetCount = 0;
  const sampleAssetNames: string[] = [];
  let inspectedWithAssetUtil = false;

  if (process.platform === 'darwin' && isValidBomStore) {
    try {
      const proc = Bun.spawnSync(['/usr/bin/assetutil', '--info', assetsCarPath], {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 8000,
      });
      if (proc.exitCode === 0 && proc.stdout) {
        const parsed = JSON.parse(Buffer.from(proc.stdout).toString('utf8'));
        if (Array.isArray(parsed)) {
          inspectedWithAssetUtil = true;
          const names = new Set<string>();
          for (const item of parsed) {
            if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).Name === 'string') {
              assetCount += 1;
              names.add((item as Record<string, unknown>).Name as string);
            }
          }
          sampleAssetNames.push(...Array.from(names).slice(0, 20));
        }
      }
    } catch {
      // assetutil optional
    }
  }

  return {
    fileSizeBytes: stat.size,
    isValidBomStore,
    assetCount,
    sampleAssetNames,
    inspectedWithAssetUtil,
  };
}

function detectRnBundleFormat(jsBundlePath: string): {
  format: RnBundleFormat;
  hermesInfo: HermesBytecodeInfo | null;
} {
  try {
    const fd = fs.openSync(jsBundlePath, 'r');
    const head = Buffer.alloc(80);
    const bytesRead = fs.readSync(fd, head, 0, 80, 0);
    fs.closeSync(fd);
    if (bytesRead >= 8 && head.subarray(0, 8).equals(HERMES_MAGIC)) {
      return {
        format: 'hermes-bytecode',
        hermesInfo: parseHermesBytecodeHeader(head.subarray(0, bytesRead)),
      };
    }
    return { format: 'plain-js', hermesInfo: null };
  } catch {
    return { format: 'none', hermesInfo: null };
  }
}

function listEmbeddedFrameworks(appBundleDir: string): string[] {
  const fwDir = path.join(appBundleDir, 'Frameworks');
  if (!fs.existsSync(fwDir) || !fs.statSync(fwDir).isDirectory()) return [];
  return fs
    .readdirSync(fwDir)
    .filter((name) => name.endsWith('.framework') || name.endsWith('.dylib'))
    .sort();
}

function findAppIcons(appBundleDir: string): string[] {
  const entries = fs.readdirSync(appBundleDir);
  const icons = entries
    .filter((name) => /^AppIcon.*\.png$/i.test(name) || /^Icon.*\.png$/i.test(name))
    .map((name) => path.join(appBundleDir, name))
    .filter((p) => fs.statSync(p).isFile());
  // Sort largest file first (higher resolution icons first)
  icons.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
  return icons;
}

function findLaunchStoryboard(appBundleDir: string, storyboardName: string | null): string | null {
  if (storyboardName) {
    const base = storyboardName.replace(/\.storyboardc?$/i, '');
    const direct = path.join(appBundleDir, `${base}.storyboardc`);
    if (fs.existsSync(direct)) return direct;
    const baseLproj = path.join(appBundleDir, 'Base.lproj', `${base}.storyboardc`);
    if (fs.existsSync(baseLproj)) return baseLproj;
  }
  const fallback = path.join(appBundleDir, 'LaunchScreen.storyboardc');
  if (fs.existsSync(fallback)) return fallback;
  return null;
}

function detectBinaryMarker(execBuf: Buffer | null, marker: string): boolean {
  if (!execBuf || execBuf.length === 0) return false;
  return execBuf.includes(Buffer.from(marker, 'ascii'));
}

function detectPayload(
  appBundleDir: string,
  metadata: IpaMetadata,
  machO: MachOInspection | null,
  execBuf: Buffer | null
): IpaPayloadInfo {
  const embeddedFrameworks = listEmbeddedFrameworks(appBundleDir);
  const appIcons = findAppIcons(appBundleDir);
  const launchStoryboardPath = findLaunchStoryboard(appBundleDir, metadata.launchStoryboardName);
  const assetsCarPath = path.join(appBundleDir, 'Assets.car');
  const hasAssetsCar = fs.existsSync(assetsCarPath);
  const assetsCarInfo = hasAssetsCar ? inspectAssetsCar(assetsCarPath) : null;
  const hasCodeSignature = fs.existsSync(path.join(appBundleDir, '_CodeSignature'));
  const hasMobileProvision = fs.existsSync(path.join(appBundleDir, 'embedded.mobileprovision'));

  // 1. React Native / Expo
  const mainJsBundle = path.join(appBundleDir, 'main.jsbundle');
  let rnJsBundlePath: string | null = fs.existsSync(mainJsBundle) ? mainJsBundle : null;
  if (!rnJsBundlePath) {
    const rootFiles = fs.readdirSync(appBundleDir);
    const otherBundle = rootFiles.find((f) => f.endsWith('.jsbundle'));
    if (otherBundle) rnJsBundlePath = path.join(appBundleDir, otherBundle);
  }
  const rnBundleProbe = rnJsBundlePath
    ? detectRnBundleFormat(rnJsBundlePath)
    : { format: 'none' as RnBundleFormat, hermesInfo: null };
  const rnBundleFormat = rnBundleProbe.format;
  const hermesInfo = rnBundleProbe.hermesInfo;

  // 2. Capacitor / Cordova
  const capPublicDir = path.join(appBundleDir, 'public');
  const capIndexHtml = path.join(capPublicDir, 'index.html');
  const capConfigJson = path.join(appBundleDir, 'capacitor.config.json');
  const cordovaWwwDir = path.join(appBundleDir, 'www');
  const cordovaIndexHtml = path.join(cordovaWwwDir, 'index.html');
  const cordovaConfigXml = path.join(appBundleDir, 'config.xml');

  // 3. Flutter
  const flutterAssetsCandidate = fs.existsSync(
    path.join(appBundleDir, 'Frameworks', 'App.framework', 'flutter_assets')
  )
    ? path.join(appBundleDir, 'Frameworks', 'App.framework', 'flutter_assets')
    : fs.existsSync(path.join(appBundleDir, 'flutter_assets'))
      ? path.join(appBundleDir, 'flutter_assets')
      : null;

  const hasFlutterFw = embeddedFrameworks.some((f) => /^Flutter\.framework$|^App\.framework$/i.test(f));
  const hasCapacitorFw = embeddedFrameworks.some((f) => /^Capacitor\.framework$/i.test(f));
  const hasCordovaFw = embeddedFrameworks.some((f) => /^Cordova\.framework$/i.test(f));
  const hasHermesFw = embeddedFrameworks.some((f) => /^hermes\.framework$/i.test(f));
  const linked = new Set(machO?.linkedFrameworks ?? []);

  const signals: string[] = [];
  let framework: IpaFrameworkKind = 'unknown';
  let frameworkConfidence: 'high' | 'medium' | 'low' = 'low';
  let webBundleDir: string | null = null;
  let webEntryHtmlPath: string | null = null;
  let capacitorConfigPath: string | null = null;

  if (rnJsBundlePath || hasHermesFw || linked.has('hermes')) {
    framework = 'react-native';
    frameworkConfidence = 'high';
    if (rnJsBundlePath) signals.push(`jsbundle:${path.basename(rnJsBundlePath)} (${rnBundleFormat})`);
    if (hasHermesFw || linked.has('hermes')) signals.push('framework:hermes');
  } else if (fs.existsSync(capIndexHtml) && (fs.existsSync(capConfigJson) || hasCapacitorFw)) {
    framework = 'capacitor';
    frameworkConfidence = 'high';
    webBundleDir = capPublicDir;
    webEntryHtmlPath = capIndexHtml;
    capacitorConfigPath = fs.existsSync(capConfigJson) ? capConfigJson : null;
    signals.push('web:public/index.html');
    if (capacitorConfigPath) signals.push('config:capacitor.config.json');
    if (hasCapacitorFw) signals.push('framework:Capacitor');
  } else if (fs.existsSync(cordovaIndexHtml) && (fs.existsSync(cordovaConfigXml) || hasCordovaFw)) {
    framework = 'cordova';
    frameworkConfidence = 'high';
    webBundleDir = cordovaWwwDir;
    webEntryHtmlPath = cordovaIndexHtml;
    signals.push('web:www/index.html');
    if (fs.existsSync(cordovaConfigXml)) signals.push('config:config.xml');
    if (hasCordovaFw) signals.push('framework:Cordova');
  } else if (hasFlutterFw || flutterAssetsCandidate) {
    framework = 'flutter';
    frameworkConfidence = 'high';
    if (hasFlutterFw) signals.push('framework:Flutter');
    if (flutterAssetsCandidate) signals.push('assets:flutter_assets');
  } else if (fs.existsSync(capIndexHtml)) {
    // Generic public/index.html webview bundle (e.g. Capacitor without config file)
    framework = 'capacitor';
    frameworkConfidence = 'medium';
    webBundleDir = capPublicDir;
    webEntryHtmlPath = capIndexHtml;
    signals.push('web:public/index.html');
  } else if (fs.existsSync(path.join(appBundleDir, 'compose-resources'))) {
    framework = 'compose-multiplatform';
    frameworkConfidence = 'high';
    signals.push('assets:compose-resources');
    if (linked.has('SwiftUI')) signals.push('framework:SwiftUI');
  } else if (
    linked.has('WebKit') &&
    (detectBinaryMarker(execBuf, 'tauri://') ||
      detectBinaryMarker(execBuf, '__TAURI__') ||
      detectBinaryMarker(execBuf, 'tauri_runtime_wry'))
  ) {
    framework = 'tauri';
    frameworkConfidence = 'high';
    signals.push('framework:WebKit', 'binary:tauri-runtime-marker');
  } else if (linked.has('SwiftUI')) {
    framework = 'native-swiftui';
    frameworkConfidence = 'high';
    signals.push('framework:SwiftUI');
    if (linked.has('UIKit')) signals.push('framework:UIKit');
  } else if (linked.has('UIKit')) {
    framework = 'native-uikit';
    frameworkConfidence = 'high';
    signals.push('framework:UIKit');
  } else if (metadata.executableName && machO) {
    framework = 'native-uikit';
    frameworkConfidence = 'low';
    signals.push('macho:executable-present');
  }

  return {
    framework,
    frameworkConfidence,
    frameworkSignals: signals,
    rnJsBundlePath,
    rnBundleFormat,
    hermesInfo,
    webBundleDir,
    webEntryHtmlPath,
    capacitorConfigPath,
    flutterAssetsDir: flutterAssetsCandidate,
    appIcons,
    launchStoryboardPath,
    hasAssetsCar,
    assetsCarInfo,
    hasCodeSignature,
    hasMobileProvision,
    embeddedFrameworks,
  };
}

// ============================================================================
// Top-Level `.ipa` Extraction & Inspection API
// ============================================================================

export function extractAndInspectIpa(
  ipaPath: string,
  options: ExtractIpaOptions = {}
): ExtractedIpaHandle {
  const absIpaPath = path.resolve(ipaPath);
  if (!fs.existsSync(absIpaPath)) {
    throw new IpaValidationError('FILE_NOT_FOUND', `IPA or .app bundle not found: ${absIpaPath}`);
  }

  // Support unpacked `.app` bundles directly (PeachSim parity: `openpeach open ./MyApp.app`)
  const stat = fs.statSync(absIpaPath);
  if (stat.isDirectory() && absIpaPath.toLowerCase().endsWith('.app')) {
    const srcInfoPlist = path.join(absIpaPath, 'Info.plist');
    if (!fs.existsSync(srcInfoPlist) || !fs.statSync(srcInfoPlist).isFile()) {
      throw new IpaValidationError(
        'MISSING_INFO_PLIST',
        `Invalid .app bundle: missing Info.plist inside ${path.basename(absIpaPath)}/.`
      );
    }
    const ownsExtractDir = !options.extractDir;
    const extractDir = options.extractDir
      ? path.resolve(options.extractDir)
      : fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-app-'));
    const appBundleName = path.basename(absIpaPath);
    const appBundleDir = path.join(extractDir, 'Payload', appBundleName);
    fs.mkdirSync(path.dirname(appBundleDir), { recursive: true });
    fs.cpSync(absIpaPath, appBundleDir, { recursive: true });

    const cleanup = () => {
      if (ownsExtractDir) {
        fs.rmSync(extractDir, { recursive: true, force: true });
      }
    };

    try {
      let entryCount = 0;
      let totalBytes = 0;
      const walkCount = (dir: string) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          entryCount += 1;
          const p = path.join(dir, ent.name);
          if (ent.isDirectory()) walkCount(p);
          else if (ent.isFile()) totalBytes += fs.statSync(p).size;
        }
      };
      walkCount(appBundleDir);

      const plistBuf = fs.readFileSync(path.join(appBundleDir, 'Info.plist'));
      const rawPlist = parsePlistBuffer(plistBuf);
      const metadata = extractMetadataFromPlist(rawPlist);

      let machO: MachOInspection | null = null;
      let execBuf: Buffer | null = null;
      if (metadata.executableName) {
        const execPath = path.join(appBundleDir, metadata.executableName);
        if (fs.existsSync(execPath) && fs.statSync(execPath).isFile()) {
          execBuf = fs.readFileSync(execPath);
          machO = inspectMachOBuffer(execBuf, execPath);
        }
      }

      const payload = detectPayload(appBundleDir, metadata, machO, execBuf);
      const inspection: IpaInspection = {
        ipaPath: absIpaPath,
        archiveSizeBytes: totalBytes,
        entryCount,
        uncompressedBytes: totalBytes,
        appBundleName,
        appBundleRelPath: `Payload/${appBundleName}`,
        metadata,
        machO,
        payload,
      };
      return {
        ipaPath: absIpaPath,
        extractDir,
        appBundleDir,
        inspection,
        cleanup,
      };
    } catch (err) {
      cleanup();
      throw err;
    }
  }

  if (!stat.isFile()) {
    throw new IpaValidationError('FILE_NOT_FOUND', `IPA file not found: ${absIpaPath}`);
  }

  const maxEntries = options.maxEntries ?? DEFAULT_IPA_MAX_ENTRIES;
  const maxUncompressedBytes = options.maxUncompressedBytes ?? DEFAULT_IPA_MAX_UNCOMPRESSED_BYTES;
  const archiveBuf = fs.readFileSync(absIpaPath);
  const entries = listZipEntries(archiveBuf, maxEntries);

  // Security pre-check on all entries before writing anything to disk
  let declaredTotal = 0;
  for (const entry of entries) {
    validateSafeZipEntryPath(entry.name);
    if (entry.isSymlink) {
      throw new IpaSecurityError(
        'SYMLINK_NOT_ALLOWED',
        `Symlink entry not permitted in .ipa archive: "${entry.name}"`,
        entry.name
      );
    }
    declaredTotal += entry.uncompressedSize;
    if (declaredTotal > maxUncompressedBytes) {
      throw new IpaSecurityError(
        'MAX_UNCOMPRESSED_BYTES_EXCEEDED',
        `Declared uncompressed size (${declaredTotal} bytes) exceeds limit (${maxUncompressedBytes} bytes).`,
        entry.name
      );
    }
  }

  const ownsExtractDir = !options.extractDir;
  const extractDir = options.extractDir
    ? path.resolve(options.extractDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-ipa-'));
  fs.mkdirSync(extractDir, { recursive: true });

  const cleanup = () => {
    if (ownsExtractDir) {
      fs.rmSync(extractDir, { recursive: true, force: true });
    }
  };

  try {
    let totalExtractedBytes = 0;
    for (const entry of entries) {
      const safeRel = validateSafeZipEntryPath(entry.name);
      const outPath = path.resolve(extractDir, safeRel);
      const relCheck = path.relative(extractDir, outPath);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        throw new IpaSecurityError('ZIP_SLIP', `Resolved path escapes extraction root: "${entry.name}"`, entry.name);
      }
      if (entry.isDirectory) {
        fs.mkdirSync(outPath, { recursive: true });
        continue;
      }
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const remaining = maxUncompressedBytes - totalExtractedBytes;
      const data = readZipEntryData(archiveBuf, entry, remaining);
      totalExtractedBytes += data.length;
      fs.writeFileSync(outPath, data);
    }

    // Locate Payload/<App>.app (or fallback to top-level <App>.app used by some unsigned CI .ipa builds)
    const payloadDir = path.join(extractDir, 'Payload');
    let bundleParentDir: string;
    let bundleRelPrefix: string;
    let appBundles: string[];

    if (fs.existsSync(payloadDir) && fs.statSync(payloadDir).isDirectory()) {
      bundleParentDir = payloadDir;
      bundleRelPrefix = 'Payload/';
      appBundles = fs
        .readdirSync(payloadDir)
        .filter((name) => name.endsWith('.app') && fs.statSync(path.join(payloadDir, name)).isDirectory())
        .sort();
      if (appBundles.length === 0) {
        throw new IpaValidationError(
          'MISSING_APP_BUNDLE',
          'Invalid .ipa archive: no *.app bundle found under Payload/.'
        );
      }
    } else {
      const rootAppBundles = fs
        .readdirSync(extractDir)
        .filter(
          (name) =>
            name.endsWith('.app') &&
            fs.statSync(path.join(extractDir, name)).isDirectory() &&
            fs.existsSync(path.join(extractDir, name, 'Info.plist'))
        )
        .sort();
      if (rootAppBundles.length === 0) {
        throw new IpaValidationError('MISSING_PAYLOAD', 'Invalid .ipa archive: missing top-level Payload/ directory.');
      }
      bundleParentDir = extractDir;
      bundleRelPrefix = '';
      appBundles = rootAppBundles;
    }

    const appBundleName = appBundles[0]!;
    const appBundleDir = path.join(bundleParentDir, appBundleName);
    const infoPlistPath = path.join(appBundleDir, 'Info.plist');
    if (!fs.existsSync(infoPlistPath) || !fs.statSync(infoPlistPath).isFile()) {
      throw new IpaValidationError(
        'MISSING_INFO_PLIST',
        `Invalid .ipa bundle: missing Info.plist inside ${bundleRelPrefix}${appBundleName}/.`
      );
    }

    const plistBuf = fs.readFileSync(infoPlistPath);
    const rawPlist = parsePlistBuffer(plistBuf);
    const metadata = extractMetadataFromPlist(rawPlist);

    // Inspect Mach-O binary if present
    let machO: MachOInspection | null = null;
    let execBuf: Buffer | null = null;
    if (metadata.executableName) {
      const execPath = path.join(appBundleDir, metadata.executableName);
      if (fs.existsSync(execPath) && fs.statSync(execPath).isFile()) {
        execBuf = fs.readFileSync(execPath);
        machO = inspectMachOBuffer(execBuf, execPath);
      }
    }

    const payload = detectPayload(appBundleDir, metadata, machO, execBuf);

    const inspection: IpaInspection = {
      ipaPath: absIpaPath,
      archiveSizeBytes: archiveBuf.length,
      entryCount: entries.length,
      uncompressedBytes: totalExtractedBytes,
      appBundleName,
      appBundleRelPath: `${bundleRelPrefix}${appBundleName}`,
      metadata,
      machO,
      payload,
    };

    return {
      ipaPath: absIpaPath,
      extractDir,
      appBundleDir,
      inspection,
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * Inspects an `.ipa` file and automatically cleans up its temporary extraction directory.
 */
export function inspectIpa(ipaPath: string, options: ExtractIpaOptions = {}): IpaInspection {
  const handle = extractAndInspectIpa(ipaPath, options);
  try {
    return handle.inspection;
  } finally {
    handle.cleanup();
  }
}
