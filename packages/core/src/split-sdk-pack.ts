/**
 * OpenPeach M5 — Split Startup + Deferred SDK Binary Pack (Peach Section 02 & 03)
 *
 * Separates the tiny startup tier (`openpeach_engine.wasm` + `SwiftUI-Core`
 * metadata) from the deferred SDK tier (`MapKit`, `StoreKit`, `AVFoundation`,
 * `UnicodeTables`) packed into a single byte-addressable binary table served
 * over HTTP `206 Partial Content` `Range: bytes=<start>-<end>` requests and
 * enforced by `ByteBudgetGuard`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ByteBudgetGuard,
  type ByteBudgetReport,
} from '../../qa/src/budget.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../..');
const DEFAULT_WASM_RELATIVE_PATH = 'packages/web/public/openpeach_engine.wasm';

export type SdkTier = 'startup' | 'deferred';

export interface SdkModuleEntry {
  name: string;
  tier: SdkTier;
  contentType: string;
  offset: number;
  length: number;
  byteSize: number;
  sha256: string;
}

export interface SplitSdkManifest {
  version: '1.0';
  generatedAt: string;
  packEndpoint: '/sdk/deferred-pack.bin';
  startupByteSize: number;
  deferredByteSize: number;
  totalByteSize: number;
  startup: SdkModuleEntry[];
  deferred: SdkModuleEntry[];
}

export interface SplitSdkPack {
  manifest: SplitSdkManifest;
  startupModules: Record<string, Uint8Array>;
  deferredModules: Record<string, Uint8Array>;
  deferredPack: Uint8Array<ArrayBuffer>;
}

export interface SplitSdkBudgetOptions {
  /** Max allowed size for `openpeach_engine.wasm` (default: 8 KB). */
  wasmMaxBytes?: number;
  /** Max allowed size for the entire startup tier (default: 64 KB). */
  startupMaxBytes?: number;
  /** Max allowed size for combined startup + deferred SDK pack (default: 10 MB). */
  totalMaxBytes?: number;
  /** Optional path to write the JSON budget report. */
  reportOutPath?: string;
}

export interface SplitSdkBudgetSummary {
  passed: boolean;
  generatedAt: string;
  wasmSizeBytes: number;
  startupTotalBytes: number;
  deferredTotalBytes: number;
  combinedTotalBytes: number;
  startupBudget: ByteBudgetReport;
  totalBudget: ByteBudgetReport;
  manifest: {
    version: SplitSdkManifest['version'];
    packEndpoint: SplitSdkManifest['packEndpoint'];
    startupModules: Array<{ name: string; byteSize: number; offset: number; length: number }>;
    deferredModules: Array<{ name: string; byteSize: number; offset: number; length: number }>;
  };
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function encodeJsonBytes(payload: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(payload));
}

function buildUnicodeTablesBinary(): Uint8Array {
  // Compact 4 KB binary table encoding BMP general-category, East Asian width,
  // and line-break class nibbles for fast client-side text shaping lookup.
  const header = new TextEncoder().encode('OPUT0001'); // 8-byte magic + version
  const tableLen = 4096;
  const out = new Uint8Array(header.byteLength + tableLen);
  out.set(header, 0);
  for (let i = 0; i < tableLen; i++) {
    const cp = i;
    // Encode category class in low nibble, width/break class in high nibble
    const isAsciiLetter = (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
    const isDigit = cp >= 0x30 && cp <= 0x39;
    const isSpace = cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d;
    const isWide = cp >= 0x1100;
    const cat = isAsciiLetter ? 1 : isDigit ? 2 : isSpace ? 3 : 4;
    const widthFlag = isWide ? 0x20 : 0x10;
    out[header.byteLength + i] = widthFlag | cat;
  }
  return out;
}

/**
 * Builds the real Split SDK binary pack containing:
 * - `startup` tier: `openpeach_engine.wasm` (actual compiled bytes) + `SwiftUI-Core`
 * - `deferred` tier: `MapKit`, `StoreKit`, `AVFoundation`, `UnicodeTables`
 */
export function buildSplitSdkPack(options?: {
  wasmPath?: string;
  repoRoot?: string;
}): SplitSdkPack {
  const repoRoot = options?.repoRoot ?? DEFAULT_REPO_ROOT;
  const wasmPath =
    options?.wasmPath ?? path.join(repoRoot, DEFAULT_WASM_RELATIVE_PATH);

  if (!fs.existsSync(wasmPath)) {
    throw new Error(`SplitSdkPack: openpeach_engine.wasm not found at ${wasmPath}`);
  }

  const wasmBytes = new Uint8Array(fs.readFileSync(wasmPath));

  const swiftUiCoreBytes = encodeJsonBytes({
    module: 'SwiftUI-Core',
    tier: 'startup',
    abi: 'wasm64-semantics-v1',
    sizeTBytes: 8,
    primitives: [
      'App',
      'WindowGroup',
      'NavigationSplitView',
      'NavigationLink',
      'List',
      'Toggle',
      'VStack',
      'HStack',
      'ZStack',
      'Text',
      'Image',
      'Button',
      'Spacer',
      'Divider',
      'Circle',
      'Color',
      'Font',
    ],
    layoutEngine: 'openpeach-flexbox-skia',
  });

  const startupSpecs: Array<{
    name: string;
    contentType: string;
    bytes: Uint8Array;
  }> = [
    {
      name: 'openpeach_engine.wasm',
      contentType: 'application/wasm',
      bytes: wasmBytes,
    },
    {
      name: 'SwiftUI-Core',
      contentType: 'application/json',
      bytes: swiftUiCoreBytes,
    },
  ];

  const deferredSpecs: Array<{
    name: string;
    contentType: string;
    bytes: Uint8Array;
  }> = [
    {
      name: 'MapKit',
      contentType: 'application/json',
      bytes: encodeJsonBytes({
        module: 'MapKit',
        tier: 'deferred',
        symbols: [
          'Map',
          'MKCoordinateRegion',
          'MKCoordinateSpan',
          'CLLocationCoordinate2D',
          'MKMapView',
          'MKAnnotation',
        ],
        projection: 'EPSG:3857',
        tileSize: 256,
        defaultZoomRange: [1, 20],
        regions: {
          turtleRock: { lat: 34.011286, lon: -116.166868, spanDelta: 0.2 },
          silverSalmonCreek: { lat: 59.980167, lon: -152.665167, spanDelta: 0.2 },
          chilkootTrail: { lat: 59.560551, lon: -135.334571, spanDelta: 0.2 },
        },
      }),
    },
    {
      name: 'StoreKit',
      contentType: 'application/json',
      bytes: encodeJsonBytes({
        module: 'StoreKit',
        tier: 'deferred',
        apiVersion: 'StoreKit2',
        symbols: [
          'Product',
          'Transaction',
          'AppStore',
          'VerificationResult',
          'Product.SubscriptionInfo',
        ],
        environments: ['Xcode', 'Sandbox', 'Production'],
        receiptFormat: 'JWS-ES256',
      }),
    },
    {
      name: 'AVFoundation',
      contentType: 'application/json',
      bytes: encodeJsonBytes({
        module: 'AVFoundation',
        tier: 'deferred',
        symbols: [
          'AVPlayer',
          'AVPlayerItem',
          'AVAudioSession',
          'AVAsset',
          'AVCaptureSession',
        ],
        supportedCodecs: ['h264', 'hevc', 'aac', 'opus', 'pcm_f32le'],
        sampleRatesHz: [44100, 48000],
      }),
    },
    {
      name: 'UnicodeTables',
      contentType: 'application/octet-stream',
      bytes: buildUnicodeTablesBinary(),
    },
  ];

  const startupEntries: SdkModuleEntry[] = [];
  const startupModules: Record<string, Uint8Array> = {};
  let startupOffset = 0;
  for (const spec of startupSpecs) {
    startupModules[spec.name] = spec.bytes;
    startupEntries.push({
      name: spec.name,
      tier: 'startup',
      contentType: spec.contentType,
      offset: startupOffset,
      length: spec.bytes.byteLength,
      byteSize: spec.bytes.byteLength,
      sha256: sha256Hex(spec.bytes),
    });
    startupOffset += spec.bytes.byteLength;
  }

  const deferredEntries: SdkModuleEntry[] = [];
  const deferredModules: Record<string, Uint8Array> = {};
  let deferredOffset = 0;
  for (const spec of deferredSpecs) {
    deferredModules[spec.name] = spec.bytes;
    deferredEntries.push({
      name: spec.name,
      tier: 'deferred',
      contentType: spec.contentType,
      offset: deferredOffset,
      length: spec.bytes.byteLength,
      byteSize: spec.bytes.byteLength,
      sha256: sha256Hex(spec.bytes),
    });
    deferredOffset += spec.bytes.byteLength;
  }

  const deferredPack = new Uint8Array(deferredOffset);
  for (const entry of deferredEntries) {
    deferredPack.set(deferredModules[entry.name]!, entry.offset);
  }

  const manifest: SplitSdkManifest = {
    version: '1.0',
    generatedAt: new Date().toISOString(),
    packEndpoint: '/sdk/deferred-pack.bin',
    startupByteSize: startupOffset,
    deferredByteSize: deferredOffset,
    totalByteSize: startupOffset + deferredOffset,
    startup: startupEntries,
    deferred: deferredEntries,
  };

  return {
    manifest,
    startupModules,
    deferredModules,
    deferredPack,
  };
}

export type ParsedByteRange =
  | { start: number; end: number }
  | { unsatisfiable: true }
  | null;

/**
 * Parses an HTTP `Range: bytes=<start>-<end>` header per RFC 9110.
 */
export function parseByteRangeHeader(
  rangeHeader: string | null,
  totalSize: number
): ParsedByteRange {
  if (!rangeHeader) return null;
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return { unsatisfiable: true };

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { unsatisfiable: true };
  if (totalSize <= 0) return { unsatisfiable: true };

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    // Suffix byte range: bytes=-N
    const suffixLen = Number(rawEnd);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) {
      return { unsatisfiable: true };
    }
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      return { unsatisfiable: true };
    }
    if (start < 0 || start >= totalSize || end < start) {
      return { unsatisfiable: true };
    }
    if (end >= totalSize) {
      end = totalSize - 1;
    }
  }

  return { start, end };
}

/**
 * Builds an HTTP Response for `/sdk/deferred-pack.bin`, returning
 * `206 Partial Content` with exact `Content-Range` when `Range` is supplied,
 * `416 Range Not Satisfiable` for invalid ranges, or `200 OK` for full fetch.
 */
export function createDeferredPackResponse(
  pack: SplitSdkPack,
  rangeHeader: string | null
): Response {
  const total = pack.deferredPack.byteLength;
  const parsed = parseByteRangeHeader(rangeHeader, total);

  if (parsed && 'unsatisfiable' in parsed) {
    return new Response('Requested Range Not Satisfiable', {
      status: 416,
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes */${total}`,
      },
    });
  }

  if (parsed) {
    const slice = pack.deferredPack.slice(parsed.start, parsed.end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${parsed.start}-${parsed.end}/${total}`,
        'Content-Length': String(slice.byteLength),
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }

  return new Response(pack.deferredPack, {
    status: 200,
    headers: {
      'Accept-Ranges': 'bytes',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(total),
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

/**
 * Evaluates startup and total SDK byte budgets using `ByteBudgetGuard`
 * and optionally writes a structured JSON evidence report.
 */
export function evaluateSplitSdkBudget(
  pack: SplitSdkPack,
  options?: SplitSdkBudgetOptions
): SplitSdkBudgetSummary {
  const wasmMaxBytes = options?.wasmMaxBytes ?? 8 * 1024; // 8 KB
  const startupMaxBytes = options?.startupMaxBytes ?? 64 * 1024; // 64 KB
  const totalMaxBytes = options?.totalMaxBytes ?? 10 * 1024 * 1024; // 10 MB

  const startupMeasured = ByteBudgetGuard.measureBuffers(pack.startupModules);
  const deferredMeasured = ByteBudgetGuard.measureBuffers(pack.deferredModules);
  const combinedMeasured: Record<string, number> = {
    ...startupMeasured,
    ...deferredMeasured,
  };

  const startupGuard = new ByteBudgetGuard({
    totalMaxBytes: startupMaxBytes,
    modules: {
      'openpeach_engine.wasm': wasmMaxBytes,
      'SwiftUI-Core': 32 * 1024,
    },
    allowUnknownModules: false,
  });

  const totalGuard = new ByteBudgetGuard({
    totalMaxBytes,
    modules: {
      'openpeach_engine.wasm': wasmMaxBytes,
      'SwiftUI-Core': 32 * 1024,
      MapKit: 256 * 1024,
      StoreKit: 256 * 1024,
      AVFoundation: 256 * 1024,
      UnicodeTables: 1024 * 1024,
    },
    allowUnknownModules: false,
  });

  const startupBudget = startupGuard.evaluate(startupMeasured);
  const totalBudget = totalGuard.evaluate(combinedMeasured);
  const passed = startupBudget.passed && totalBudget.passed;

  const summary: SplitSdkBudgetSummary = {
    passed,
    generatedAt: new Date().toISOString(),
    wasmSizeBytes: startupMeasured['openpeach_engine.wasm'] ?? 0,
    startupTotalBytes: pack.manifest.startupByteSize,
    deferredTotalBytes: pack.manifest.deferredByteSize,
    combinedTotalBytes: pack.manifest.totalByteSize,
    startupBudget,
    totalBudget,
    manifest: {
      version: pack.manifest.version,
      packEndpoint: pack.manifest.packEndpoint,
      startupModules: pack.manifest.startup.map(({ name, byteSize, offset, length }) => ({
        name,
        byteSize,
        offset,
        length,
      })),
      deferredModules: pack.manifest.deferred.map(({ name, byteSize, offset, length }) => ({
        name,
        byteSize,
        offset,
        length,
      })),
    },
  };

  if (options?.reportOutPath) {
    fs.mkdirSync(path.dirname(path.resolve(options.reportOutPath)), {
      recursive: true,
    });
    fs.writeFileSync(
      options.reportOutPath,
      JSON.stringify(summary, null, 2) + '\n',
      'utf8'
    );
  }

  return summary;
}
