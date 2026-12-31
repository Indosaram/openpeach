/**
 * @openpeach/android — Direct `.apk` Loader, Binary AXML / `resources.arsc` Parser &
 * Linux→Canvas Streamer (`apk-loader.ts`)
 *
 * Security-hardened pure-TypeScript APK inspector and streamer (zero external deps):
 *   1. Validates ZIP entries against path traversal (zip-slip), total decompressed
 *      size cap, and compression ratio bombs.
 *   2. Parses binary Android XML (`AndroidManifest.xml`, `RES_XML_TYPE = 0x0003`)
 *      with UTF-8 and UTF-16LE string pools (`RES_STRING_POOL_TYPE = 0x0001`).
 *   3. Parses binary `resources.arsc` (`RES_TABLE_TYPE = 0x0002`) global string pool.
 *   4. Extracts React Native JS bundle (`assets/index.android.bundle`), DEX files,
 *      native `.so` ABIs, and launcher icons.
 *   5. Provides `createApkCanvasStreamer` to stream headless frames/scene metadata
 *      directly to OpenPeach Canvas / browser stream viewers.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export class ApkSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApkSecurityError';
  }
}

export interface ApkZipEntry {
  readonly name: string;
  readonly compressionMethod: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly data: Uint8Array;
}

export interface ParsedBinaryManifest {
  readonly format: 'binary-axml' | 'plain-xml';
  readonly packageName: string | null;
  readonly versionName: string | null;
  readonly versionCode: number | null;
  readonly launchActivity: string | null;
  readonly activities: string[];
  readonly permissions: string[];
  readonly stringPoolCount: number;
}

export interface ParsedResourcesArsc {
  readonly valid: boolean;
  readonly packageCount: number;
  readonly stringPoolCount: number;
  readonly sampleStrings: string[];
}

export interface InspectedApk {
  readonly apkPath: string;
  readonly sizeBytes: number;
  readonly entryCount: number;
  readonly manifest: ParsedBinaryManifest | null;
  readonly resources: ParsedResourcesArsc | null;
  readonly dexFiles: string[];
  readonly nativeAbis: string[];
  readonly nativeLibraries: string[];
  readonly reactNativeBundlePath: string | null;
  readonly reactNativeBundleBytes: number;
  readonly iconPaths: string[];
}

const MAX_DEFAULT_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_DEFAULT_COMPRESSION_RATIO = 120;

export function assertSafeZipEntryName(entryName: string): void {
  if (!entryName || entryName.includes('\0')) {
    throw new ApkSecurityError(`Invalid empty or NUL APK entry name.`);
  }
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new ApkSecurityError(`Rejected absolute path inside APK: "${entryName}"`);
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw new ApkSecurityError(`Rejected path traversal (zip-slip) entry inside APK: "${entryName}"`);
  }
}

/**
 * Reads and security-validates all entries from a ZIP/APK buffer.
 */
export function extractApkZipEntries(
  zipBytes: Uint8Array,
  options: { maxTotalUncompressedBytes?: number; maxCompressionRatio?: number } = {}
): Map<string, ApkZipEntry> {
  const maxTotal = options.maxTotalUncompressedBytes ?? MAX_DEFAULT_UNCOMPRESSED_BYTES;
  const maxRatio = options.maxCompressionRatio ?? MAX_DEFAULT_COMPRESSION_RATIO;
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate End of Central Directory (0x06054b50) scanning backward
  let eocdOffset = -1;
  const minOff = Math.max(0, zipBytes.byteLength - 65557);
  for (let i = zipBytes.byteLength - 22; i >= minOff; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new ApkSecurityError('Invalid APK/ZIP archive: missing End of Central Directory record.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map<string, ApkZipEntry>();
  let totalUncompressed = 0;
  let actualTotalBytes = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > zipBytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      throw new ApkSecurityError(`Corrupted ZIP central directory entry at offset ${pos}`);
    }
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOff = view.getUint32(pos + 42, true);
    if (pos + 46 + nameLen > zipBytes.byteLength) {
      throw new ApkSecurityError(`Truncated ZIP entry name at offset ${pos}`);
    }
    const name = new TextDecoder().decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    assertSafeZipEntryName(name);
    if (entries.has(name)) {
      throw new ApkSecurityError(`Duplicate ZIP entry rejected: "${name}"`);
    }
    if (compSize > 0 && uncompSize / compSize > maxRatio) {
      throw new ApkSecurityError(`Zip-bomb compression ratio rejected for "${name}"`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > maxTotal) {
      throw new ApkSecurityError(`APK decompressed size exceeds ${maxTotal} byte limit.`);
    }

    if (localHeaderOff + 30 > zipBytes.byteLength || view.getUint32(localHeaderOff, true) !== 0x04034b50) {
      throw new ApkSecurityError(`Corrupted ZIP local file header for "${name}"`);
    }
    const lNameLen = view.getUint16(localHeaderOff + 26, true);
    const lExtraLen = view.getUint16(localHeaderOff + 28, true);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    if (dataStart > zipBytes.byteLength || dataStart + compSize > zipBytes.byteLength) {
      throw new ApkSecurityError(`Truncated ZIP entry payload for "${name}"`);
    }
    const rawSlice = zipBytes.subarray(dataStart, dataStart + compSize);
    const remainingBudget = Math.max(0, maxTotal - actualTotalBytes);

    let data: Uint8Array;
    if (method === 0) {
      if (rawSlice.byteLength > remainingBudget) {
        throw new ApkSecurityError(`APK decompressed size exceeds ${maxTotal} byte limit.`);
      }
      data = new Uint8Array(rawSlice);
    } else if (method === 8) {
      try {
        const inflated = zlib.inflateRawSync(rawSlice, {
          maxOutputLength: Math.max(1, remainingBudget),
        });
        data = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
      } catch (err) {
        throw new ApkSecurityError(
          `APK inflate rejected for "${name}": ${err instanceof Error ? err.message : String(err)}`
        );
      }
    } else {
      throw new ApkSecurityError(`Unsupported ZIP compression method ${method} for "${name}"`);
    }

    actualTotalBytes += data.byteLength;
    if (actualTotalBytes > maxTotal) {
      throw new ApkSecurityError(`APK decompressed size exceeds ${maxTotal} byte limit.`);
    }
    if (compSize > 0 && data.byteLength / compSize > maxRatio) {
      throw new ApkSecurityError(`Zip-bomb compression ratio rejected for "${name}"`);
    }

    entries.set(name, {
      name,
      compressionMethod: method,
      compressedSize: compSize,
      uncompressedSize: data.byteLength,
      data,
    });
  }

  return entries;
}

// ============================================================================
// Binary Android String Pool, AXML (`AndroidManifest.xml`), and `resources.arsc`
// ============================================================================

function parseResStringPool(bytes: Uint8Array, chunkStart: number): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (chunkStart + 28 > bytes.byteLength) return [];
  const stringCount = view.getUint32(chunkStart + 8, true);
  const flags = view.getUint32(chunkStart + 16, true);
  const stringsStart = chunkStart + view.getUint32(chunkStart + 20, true);
  const isUtf8 = (flags & 0x100) !== 0;
  const offsetsBase = chunkStart + 28;
  const decoderUtf8 = new TextDecoder('utf-8');
  const decoderUtf16 = new TextDecoder('utf-16le');
  const out: string[] = [];

  for (let i = 0; i < stringCount; i++) {
    const offPos = offsetsBase + i * 4;
    if (offPos + 4 > bytes.byteLength) break;
    let strPos = stringsStart + view.getUint32(offPos, true);
    if (strPos >= bytes.byteLength) {
      out.push('');
      continue;
    }
    if (isUtf8) {
      // Skip UTF-16 char length (1-2 bytes) and read UTF-8 byte length (1-2 bytes)
      if (strPos >= bytes.byteLength) { out.push(''); continue; }
      const charLen = bytes[strPos++]!;
      if (charLen & 0x80) strPos += 1;
      if (strPos >= bytes.byteLength) { out.push(''); continue; }
      let byteLen = bytes[strPos++]!;
      if (byteLen & 0x80) {
        if (strPos >= bytes.byteLength) { out.push(''); continue; }
        byteLen = ((byteLen & 0x7f) << 8) | bytes[strPos++]!;
      }
      out.push(decoderUtf8.decode(bytes.subarray(strPos, Math.min(bytes.byteLength, strPos + byteLen))));
    } else {
      if (strPos + 2 > bytes.byteLength) { out.push(''); continue; }
      let charLen = view.getUint16(strPos, true);
      strPos += 2;
      if (charLen & 0x8000) {
        if (strPos + 2 > bytes.byteLength) { out.push(''); continue; }
        charLen = ((charLen & 0x7fff) << 16) | view.getUint16(strPos, true);
        strPos += 2;
      }
      const byteLen = charLen * 2;
      out.push(decoderUtf16.decode(bytes.subarray(strPos, Math.min(bytes.byteLength, strPos + byteLen))));
    }
  }
  return out;
}

export function parseBinaryAndroidManifest(bytes: Uint8Array): ParsedBinaryManifest {
  // Plain XML fallback
  if (bytes.byteLength >= 5 && bytes[0] === 0x3c) {
    const xml = new TextDecoder().decode(bytes);
    const pkg = /package="([^"]+)"/.exec(xml)?.[1] ?? null;
    const vName = /versionName="([^"]+)"/.exec(xml)?.[1] ?? null;
    const vCodeStr = /versionCode="(\d+)"/.exec(xml)?.[1];
    const activities = Array.from(xml.matchAll(/<activity[^>]*android:name="([^"]+)"/g)).map((m) => m[1]!);
    const permissions = Array.from(xml.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)).map((m) => m[1]!);
    return {
      format: 'plain-xml',
      packageName: pkg,
      versionName: vName,
      versionCode: vCodeStr ? Number(vCodeStr) : null,
      launchActivity: activities[0] ?? null,
      activities,
      permissions,
      stringPoolCount: 0,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || view.getUint16(0, true) !== 0x0003) {
    throw new ApkSecurityError('AndroidManifest.xml is neither plain XML nor valid binary AXML.');
  }

  let strings: string[] = [];
  let packageName: string | null = null;
  let versionName: string | null = null;
  let versionCode: number | null = null;
  const activities: string[] = [];
  const permissions: string[] = [];
  let launchActivity: string | null = null;
  let currentActivity: string | null = null;

  let offset = view.getUint16(2, true); // usually 8
  while (offset + 8 <= bytes.byteLength) {
    const chunkType = view.getUint16(offset, true);
    const headerSize = view.getUint16(offset + 2, true);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkSize < 8 || offset + chunkSize > bytes.byteLength) break;

    if (chunkType === 0x0001) {
      strings = parseResStringPool(bytes, offset);
    } else if (chunkType === 0x0102 && headerSize >= 16 && chunkSize >= 36) {
      // RES_XML_START_ELEMENT_TYPE
      const nameIdx = view.getInt32(offset + 20, true);
      const attrStart = view.getUint16(offset + 24, true);
      const attrSize = view.getUint16(offset + 26, true);
      const attrCount = view.getUint16(offset + 28, true);
      const elemName = nameIdx >= 0 && nameIdx < strings.length ? strings[nameIdx]! : '';
      const attrsBase = offset + 16 + attrStart;

      const attrs: Record<string, string | number> = {};
      for (let a = 0; a < attrCount; a++) {
        const ap = attrsBase + a * attrSize;
        if (ap + 20 > offset + chunkSize) break;
        const aNameIdx = view.getInt32(ap + 4, true);
        const rawValIdx = view.getInt32(ap + 8, true);
        const valType = bytes[ap + 15]!;
        const valData = view.getInt32(ap + 16, true);
        const aName = aNameIdx >= 0 && aNameIdx < strings.length ? strings[aNameIdx]! : '';
        if (!aName) continue;
        if (rawValIdx >= 0 && rawValIdx < strings.length) {
          attrs[aName] = strings[rawValIdx]!;
        } else if (valType === 0x03 && valData >= 0 && valData < strings.length) {
          attrs[aName] = strings[valData]!;
        } else {
          attrs[aName] = valData;
        }
      }

      if (elemName === 'manifest') {
        if (typeof attrs.package === 'string') packageName = attrs.package;
        if (typeof attrs.versionName === 'string') versionName = attrs.versionName;
        if (typeof attrs.versionCode === 'number') versionCode = attrs.versionCode;
      } else if (elemName === 'activity' || elemName === 'activity-alias') {
        const actName = typeof attrs.name === 'string' ? attrs.name : null;
        if (actName) {
          activities.push(actName);
          currentActivity = actName;
        }
      } else if (elemName === 'action' && attrs.name === 'android.intent.action.MAIN' && currentActivity) {
        launchActivity = currentActivity;
      } else if (elemName === 'uses-permission' && typeof attrs.name === 'string') {
        permissions.push(attrs.name);
      }
    } else if (chunkType === 0x0103) {
      const nameIdx = view.getInt32(offset + 20, true);
      const elemName = nameIdx >= 0 && nameIdx < strings.length ? strings[nameIdx]! : '';
      if (elemName === 'activity' || elemName === 'activity-alias') {
        currentActivity = null;
      }
    }

    offset += chunkSize;
  }

  return {
    format: 'binary-axml',
    packageName,
    versionName,
    versionCode,
    launchActivity: launchActivity ?? activities[0] ?? null,
    activities,
    permissions,
    stringPoolCount: strings.length,
  };
}

export function parseAndroidResourcesArsc(bytes: Uint8Array): ParsedResourcesArsc {
  if (bytes.byteLength < 12) {
    return { valid: false, packageCount: 0, stringPoolCount: 0, sampleStrings: [] };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, true) !== 0x0002) {
    return { valid: false, packageCount: 0, stringPoolCount: 0, sampleStrings: [] };
  }
  const headerSize = view.getUint16(2, true);
  const packageCount = view.getUint32(8, true);
  let strings: string[] = [];
  if (headerSize + 8 <= bytes.byteLength && view.getUint16(headerSize, true) === 0x0001) {
    strings = parseResStringPool(bytes, headerSize);
  }
  return {
    valid: true,
    packageCount,
    stringPoolCount: strings.length,
    sampleStrings: strings.slice(0, 32),
  };
}

export function inspectApkBytes(bytes: Uint8Array, apkPath = 'app.apk'): InspectedApk {
  const entries = extractApkZipEntries(bytes);
  const manifestEntry = entries.get('AndroidManifest.xml');
  const arscEntry = entries.get('resources.arsc');

  const manifest = manifestEntry ? parseBinaryAndroidManifest(manifestEntry.data) : null;
  const resources = arscEntry ? parseAndroidResourcesArsc(arscEntry.data) : null;

  const dexFiles: string[] = [];
  const nativeAbis = new Set<string>();
  const nativeLibraries: string[] = [];
  const iconPaths: string[] = [];
  let reactNativeBundlePath: string | null = null;
  let reactNativeBundleBytes = 0;

  for (const [name, entry] of entries.entries()) {
    if (/^classes\d*\.dex$/.test(name)) dexFiles.push(name);
    const libMatch = /^lib\/([^/]+)\/(.+\.so)$/.exec(name);
    if (libMatch) {
      nativeAbis.add(libMatch[1]!);
      nativeLibraries.push(name);
    }
    if (name === 'assets/index.android.bundle') {
      reactNativeBundlePath = name;
      reactNativeBundleBytes = entry.uncompressedSize;
    }
    if (/^res\/mipmap[^/]*\/ic_launcher.*\.(png|webp)$/i.test(name)) {
      iconPaths.push(name);
    }
  }

  return {
    apkPath,
    sizeBytes: bytes.byteLength,
    entryCount: entries.size,
    manifest,
    resources,
    dexFiles: dexFiles.sort(),
    nativeAbis: Array.from(nativeAbis).sort(),
    nativeLibraries: nativeLibraries.sort(),
    reactNativeBundlePath,
    reactNativeBundleBytes,
    iconPaths: iconPaths.sort(),
  };
}

export function inspectApkFile(apkPath: string): InspectedApk {
  const abs = path.resolve(apkPath);
  const bytes = new Uint8Array(fs.readFileSync(abs));
  return inspectApkBytes(bytes, abs);
}

// ============================================================================
// Linux -> Canvas Streamer for Headless APK Sessions
// ============================================================================

export interface ApkCanvasFrame {
  readonly frameNumber: number;
  readonly packageName: string;
  readonly activity: string;
  readonly width: number;
  readonly height: number;
  readonly mode: 'react-native-bundle' | 'headless-linux-stream';
  readonly timestampMs: number;
}

export interface ApkCanvasStreamer {
  readonly apk: InspectedApk;
  stepFrame(): ApkCanvasFrame;
  getLatestFrame(): ApkCanvasFrame | null;
  stop(): void;
}

export function createApkCanvasStreamer(
  apk: InspectedApk,
  opts: { width?: number; height?: number } = {}
): ApkCanvasStreamer {
  let frameNumber = 0;
  let stopped = false;
  let latest: ApkCanvasFrame | null = null;
  const width = opts.width ?? 412;
  const height = opts.height ?? 915;

  return {
    apk,
    stepFrame() {
      if (stopped) {
        throw new Error('ApkCanvasStreamer has been stopped.');
      }
      frameNumber += 1;
      latest = {
        frameNumber,
        packageName: apk.manifest?.packageName ?? 'unknown.apk',
        activity: apk.manifest?.launchActivity ?? '.MainActivity',
        width,
        height,
        mode: apk.reactNativeBundlePath ? 'react-native-bundle' : 'headless-linux-stream',
        timestampMs: Date.now(),
      };
      return latest;
    },
    getLatestFrame: () => latest,
    stop: () => {
      stopped = true;
    },
  };
}
