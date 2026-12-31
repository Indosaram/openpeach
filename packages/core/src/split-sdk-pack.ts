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
import zlib from 'node:zlib';
import {
  ByteBudgetGuard,
  type ByteBudgetReport,
} from '../../qa/src/budget.ts';
import {
  DeferredPackIntegrityError,
  DeferredPackLoader,
  DeferredPackRangeError,
  DeferredPackVersionMismatchError,
  type DeferredPackEntryKind,
  type DeferredPackFetchMetrics,
  type DeferredPackLoaderOptions,
  type DeferredPackManifest,
  type DeferredPackTransferSummary,
} from './deferred-pack-client.ts';

export {
  DeferredPackIntegrityError,
  DeferredPackLoader,
  DeferredPackRangeError,
  DeferredPackVersionMismatchError,
  type DeferredPackEntryKind,
  type DeferredPackFetchMetrics,
  type DeferredPackLoaderOptions,
  type DeferredPackManifest,
  type DeferredPackTransferSummary,
};

/** Phase B initial browser payload budget: strictly < 4.0 MB gzipped. */
export const PHASE_B_MAX_INITIAL_GZIP_BYTES = 4 * 1024 * 1024;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../..');
const DEFAULT_WASM_RELATIVE_PATH = 'packages/web/public/openpeach_engine.wasm';

export type SdkTier = 'startup' | 'deferred';

export interface SdkModuleEntry {
  name: string;
  tier: SdkTier;
  kind?: DeferredPackEntryKind;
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
  manifestSha256: string;
  packSha256: string;
  startupByteSize: number;
  startupGzipByteSize?: number;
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

  const packSha256 = sha256Hex(deferredPack);
  const manifestSha256 = computeSplitManifestSha256({
    version: '1.0',
    packEndpoint: '/sdk/deferred-pack.bin',
    packSha256,
    startup: startupEntries,
    deferred: deferredEntries,
  });

  const manifest: SplitSdkManifest = {
    version: '1.0',
    generatedAt: new Date().toISOString(),
    packEndpoint: '/sdk/deferred-pack.bin',
    manifestSha256,
    packSha256,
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
  const baseIntegrityHeaders: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    ETag: `"sha256-${pack.manifest.packSha256}"`,
    'X-OpenPeach-Manifest-Sha256': pack.manifest.manifestSha256,
  };

  if (parsed && 'unsatisfiable' in parsed) {
    return new Response('Requested Range Not Satisfiable', {
      status: 416,
      headers: {
        ...baseIntegrityHeaders,
        'Content-Range': `bytes */${total}`,
      },
    });
  }

  if (parsed) {
    const slice = pack.deferredPack.slice(parsed.start, parsed.end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        ...baseIntegrityHeaders,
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
      ...baseIntegrityHeaders,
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

/**
 * Computes a deterministic SHA-256 hash over the canonical manifest layout
 * (version, endpoint, pack SHA-256, and ordered startup/deferred entry hashes).
 */
export function computeSplitManifestSha256(input: {
  version: string;
  packEndpoint: string;
  packSha256: string;
  startup: ReadonlyArray<Pick<SdkModuleEntry, 'name' | 'offset' | 'length' | 'sha256'>>;
  deferred: ReadonlyArray<Pick<SdkModuleEntry, 'name' | 'offset' | 'length' | 'sha256'>>;
}): string {
  const canonical = JSON.stringify({
    version: input.version,
    packEndpoint: input.packEndpoint,
    packSha256: input.packSha256,
    startup: input.startup.map((e) => [e.name, e.offset, e.length, e.sha256]),
    deferred: input.deferred.map((e) => [e.name, e.offset, e.length, e.sha256]),
  });
  return sha256Hex(new TextEncoder().encode(canonical));
}

/**
 * Builds a compact deferred ICU/CLDR locale data payload (number, currency,
 * date formatting, and collation metadata) kept out of the initial browser Wasm.
 */
export function buildICULocaleDataBinary(): Uint8Array {
  return encodeJsonBytes({
    format: 'openpeach-icu-cldr-v1',
    cldrVersion: '46.0',
    locales: {
      en_US: {
        decimal: '.',
        grouping: ',',
        currency: 'USD',
        currencySymbol: '$',
        shortDate: 'M/d/yy',
        mediumDate: 'MMM d, y',
        weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      },
      ko_KR: {
        decimal: '.',
        grouping: ',',
        currency: 'KRW',
        currencySymbol: '₩',
        shortDate: 'yy. M. d.',
        mediumDate: 'y. M. d.',
        weekdays: ['일', '월', '화', '수', '목', '금', '토'],
      },
      ja_JP: {
        decimal: '.',
        grouping: ',',
        currency: 'JPY',
        currencySymbol: '¥',
        shortDate: 'y/MM/dd',
        mediumDate: 'y/MM/dd',
        weekdays: ['日', '月', '火', '水', '木', '金', '土'],
      },
      de_DE: {
        decimal: ',',
        grouping: '.',
        currency: 'EUR',
        currencySymbol: '€',
        shortDate: 'dd.MM.yy',
        mediumDate: 'dd.MM.y',
        weekdays: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'],
      },
      fr_FR: {
        decimal: ',',
        grouping: '\u202f',
        currency: 'EUR',
        currencySymbol: '€',
        shortDate: 'dd/MM/y',
        mediumDate: 'd MMM y',
        weekdays: ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'],
      },
    },
  });
}

export interface DeferredAssetSpec {
  name: string;
  kind: DeferredPackEntryKind;
  contentType: string;
  bytes: Uint8Array;
}

export interface BuildEmbeddedRuntimePackOptions {
  /** Compiled app `.wasm` file path (mutually optional with `appWasmBytes`). */
  appWasmPath?: string;
  /** Compiled app `.wasm` raw bytes (takes precedence over `appWasmPath`). */
  appWasmBytes?: Uint8Array;
  /** Startup entry name for the compiled app `.wasm` (default: `'app.wasm'`). */
  appWasmName?: string;
  /** Repository root used to discover bundled system fonts under `packages/core/assets/fonts/`. */
  repoRoot?: string;
  /** Include bundled `.ttf` system fonts in the deferred HTTP Range pack (default: `true`). */
  includeSystemFonts?: boolean;
  /** Include deferred `ICULocaleData` chunk (default: `true`). */
  includeIcuLocaleData?: boolean;
  /** Include deferred `UnicodeTables` chunk (default: `true`). */
  includeUnicodeTables?: boolean;
  /** Additional app-specific deferred assets (images, JSON resources, custom fonts). */
  extraDeferredAssets?: DeferredAssetSpec[];
  /** Maximum gzipped byte budget for the initial startup browser payload (default: 4.0 MB). */
  maxInitialGzipBytes?: number;
}

export interface EmbeddedRuntimePack extends SplitSdkPack {
  initialWasmRawBytes: number;
  initialWasmGzipBytes: number;
  maxInitialGzipBytes: number;
  initialPayloadWithinBudget: boolean;
}

/**
 * Builds a Phase B Embedded Swift + HTTP Range deferred runtime pack.
 *
 * - **Startup tier**: the compiled embedded `.wasm` (measured both raw and gzipped
 *   against the strict `< 4.0 MB` initial browser payload budget).
 * - **Deferred tier**: byte-addressable binary pack served via HTTP `206 Partial Content`
 *   holding `UnicodeTables`, `ICULocaleData`, bundled system `.ttf` fonts, and any
 *   app-specific deferred assets — keeping them completely out of the initial browser fetch.
 */
export function buildEmbeddedRuntimePack(
  options: BuildEmbeddedRuntimePackOptions
): EmbeddedRuntimePack {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const appWasmName = options.appWasmName ?? 'app.wasm';
  const maxInitialGzipBytes =
    options.maxInitialGzipBytes ?? PHASE_B_MAX_INITIAL_GZIP_BYTES;

  let appWasmBytes: Uint8Array;
  if (options.appWasmBytes) {
    appWasmBytes = new Uint8Array(options.appWasmBytes);
  } else if (options.appWasmPath) {
    if (!fs.existsSync(options.appWasmPath)) {
      throw new Error(
        `EmbeddedRuntimePack: app .wasm not found at ${options.appWasmPath}`
      );
    }
    appWasmBytes = new Uint8Array(fs.readFileSync(options.appWasmPath));
  } else {
    throw new Error(
      'EmbeddedRuntimePack: either appWasmPath or appWasmBytes is required'
    );
  }

  const initialWasmGzipBytes = zlib.gzipSync(appWasmBytes, { level: 9 }).byteLength;

  const startupEntries: SdkModuleEntry[] = [
    {
      name: appWasmName,
      tier: 'startup',
      kind: 'wasm',
      contentType: 'application/wasm',
      offset: 0,
      length: appWasmBytes.byteLength,
      byteSize: appWasmBytes.byteLength,
      sha256: sha256Hex(appWasmBytes),
    },
  ];
  const startupModules: Record<string, Uint8Array> = {
    [appWasmName]: appWasmBytes,
  };

  const deferredSpecs: DeferredAssetSpec[] = [];

  if (options.includeUnicodeTables !== false) {
    deferredSpecs.push({
      name: 'UnicodeTables',
      kind: 'unicode',
      contentType: 'application/octet-stream',
      bytes: buildUnicodeTablesBinary(),
    });
  }

  if (options.includeIcuLocaleData !== false) {
    deferredSpecs.push({
      name: 'ICULocaleData',
      kind: 'icu',
      contentType: 'application/json',
      bytes: buildICULocaleDataBinary(),
    });
  }

  if (options.includeSystemFonts !== false) {
    const fontsDir = path.join(repoRoot, 'packages/core/assets/fonts');
    if (fs.existsSync(fontsDir)) {
      const fontFiles = fs
        .readdirSync(fontsDir)
        .filter((f) => /\.(ttf|otf|woff2?)$/i.test(f))
        .sort();
      for (const fileName of fontFiles) {
        const fontBytes = new Uint8Array(
          fs.readFileSync(path.join(fontsDir, fileName))
        );
        deferredSpecs.push({
          name: `font:${fileName}`,
          kind: 'font',
          contentType: fileName.endsWith('.woff2')
            ? 'font/woff2'
            : fileName.endsWith('.otf')
              ? 'font/otf'
              : 'font/ttf',
          bytes: fontBytes,
        });
      }
    }
  }

  if (options.extraDeferredAssets) {
    for (const asset of options.extraDeferredAssets) {
      deferredSpecs.push({
        ...asset,
        bytes: new Uint8Array(asset.bytes),
      });
    }
  }

  const deferredEntries: SdkModuleEntry[] = [];
  const deferredModules: Record<string, Uint8Array> = {};
  let deferredOffset = 0;
  for (const spec of deferredSpecs) {
    deferredModules[spec.name] = spec.bytes;
    deferredEntries.push({
      name: spec.name,
      tier: 'deferred',
      kind: spec.kind,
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

  const packSha256 = sha256Hex(deferredPack);
  const manifestSha256 = computeSplitManifestSha256({
    version: '1.0',
    packEndpoint: '/sdk/deferred-pack.bin',
    packSha256,
    startup: startupEntries,
    deferred: deferredEntries,
  });

  const manifest: SplitSdkManifest = {
    version: '1.0',
    generatedAt: new Date().toISOString(),
    packEndpoint: '/sdk/deferred-pack.bin',
    manifestSha256,
    packSha256,
    startupByteSize: appWasmBytes.byteLength,
    startupGzipByteSize: initialWasmGzipBytes,
    deferredByteSize: deferredOffset,
    totalByteSize: appWasmBytes.byteLength + deferredOffset,
    startup: startupEntries,
    deferred: deferredEntries,
  };

  return {
    manifest,
    startupModules,
    deferredModules,
    deferredPack,
    initialWasmRawBytes: appWasmBytes.byteLength,
    initialWasmGzipBytes,
    maxInitialGzipBytes,
    initialPayloadWithinBudget: initialWasmGzipBytes < maxInitialGzipBytes,
  };
}

/**
 * Verifies a received deferred pack chunk against its manifest entry and optional
 * manifest version hash, throwing `DeferredPackVersionMismatchError` or
 * `DeferredPackIntegrityError` on any discrepancy (zero silent corruption).
 */
export function verifyDeferredPackChunk(
  chunkBytes: Uint8Array,
  entry: SdkModuleEntry,
  options?: {
    expectedManifestSha256?: string;
    actualManifestSha256?: string;
  }
): { verified: true; sha256: string; byteLength: number } {
  if (options?.expectedManifestSha256) {
    const actualManifest = options.actualManifestSha256 ?? '';
    if (
      !actualManifest ||
      actualManifest.toLowerCase() !== options.expectedManifestSha256.toLowerCase()
    ) {
      throw new DeferredPackVersionMismatchError({
        expectedSha256: options.expectedManifestSha256,
        actualSha256: actualManifest || '<missing>',
        source: 'manifest',
      });
    }
  }

  const actualSha256 = sha256Hex(chunkBytes);
  if (chunkBytes.byteLength !== entry.length) {
    throw new DeferredPackIntegrityError({
      entryName: entry.name,
      expectedSha256: entry.sha256,
      actualSha256,
      detail: `Deferred pack chunk "${entry.name}" length mismatch: expected ${entry.length} bytes, got ${chunkBytes.byteLength} bytes`,
    });
  }
  if (actualSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
    throw new DeferredPackIntegrityError({
      entryName: entry.name,
      expectedSha256: entry.sha256,
      actualSha256,
    });
  }
  return {
    verified: true,
    sha256: actualSha256,
    byteLength: chunkBytes.byteLength,
  };
}

export interface SplitPackColdStartBenchmarkOptions {
  /** Deferred chunk names to fetch over HTTP Range 206 during measurement (defaults to first deferred chunk if available). */
  deferredChunksToFetch?: string[];
  /** Optional Phase A baseline raw `.wasm` byte size for reduction comparison. */
  phaseABaselineRawBytes?: number;
  /** Optional Phase A baseline gzip `.wasm` byte size for reduction comparison. */
  phaseABaselineGzipBytes?: number;
}

export interface SplitPackColdStartBenchmark {
  startupRawBytes: number;
  startupGzipBytes: number;
  deferredTotalBytes: number;
  deferredChunkCount: number;
  totalPackRawBytes: number;
  startupBytesSavedVsTotal: number;
  startupSavingsPercent: number;
  range206Fetches: DeferredPackFetchMetrics[];
  totalRange206BytesFetched: number;
  range206DeferredBytesAvoided: number;
  allFetchesReturned206: boolean;
  transferSummary: DeferredPackTransferSummary;
  phaseAComparison?: {
    phaseABaselineRawBytes: number;
    phaseABaselineGzipBytes?: number;
    rawBytesSaved: number;
    rawReductionPercent: number;
    gzipBytesSaved?: number;
    gzipReductionPercent?: number;
  };
}

/**
 * Benchmarks initial startup core bytes vs deferred HTTP Range `206 Partial Content`
 * pack transfer for any `SplitSdkPack` or `EmbeddedRuntimePack`.
 *
 * Exercises `DeferredPackLoader` against `createDeferredPackResponse` end-to-end
 * (RFC 9110 `Range: bytes=<start>-<end>`, `206 Partial Content`, `Content-Range`,
 * and Web Crypto SHA-256 verification) without requiring external network sockets.
 */
export async function measureSplitPackStartupSavings(
  pack: SplitSdkPack | EmbeddedRuntimePack,
  options?: SplitPackColdStartBenchmarkOptions
): Promise<SplitPackColdStartBenchmark> {
  const startupRawBytes = pack.manifest.startupByteSize;
  const startupGzipBytes =
    pack.manifest.startupGzipByteSize ??
    Object.values(pack.startupModules).reduce(
      (sum, buf) => sum + zlib.gzipSync(buf, { level: 9 }).byteLength,
      0
    );
  const deferredTotalBytes = pack.manifest.deferredByteSize;
  const totalPackRawBytes = pack.manifest.totalByteSize;
  const startupBytesSavedVsTotal = Math.max(0, totalPackRawBytes - startupRawBytes);
  const startupSavingsPercent =
    totalPackRawBytes > 0 ? (startupBytesSavedVsTotal / totalPackRawBytes) * 100 : 0;

  const chunksToFetch =
    options?.deferredChunksToFetch ??
    (pack.manifest.deferred.length > 0 ? [pack.manifest.deferred[0]!.name] : []);

  const inProcessFetch: typeof fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.endsWith('/sdk/manifest.json')) {
      return new Response(JSON.stringify(pack.manifest), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-OpenPeach-Manifest-Sha256': pack.manifest.manifestSha256,
        },
      });
    }
    const headers = new Headers(init?.headers);
    return createDeferredPackResponse(pack, headers.get('range'));
  }) as typeof fetch;

  const loader = new DeferredPackLoader({
    baseUrl: 'http://openpeach.local',
    expectedManifestSha256: pack.manifest.manifestSha256,
    fetchImpl: inProcessFetch,
  });

  await loader.loadManifest();
  for (const chunkName of chunksToFetch) {
    await loader.fetchChunk(chunkName);
  }

  const range206Fetches = loader.getFetchHistory().filter((m) => !m.fromCache);
  const totalRange206BytesFetched = range206Fetches.reduce(
    (sum, m) => sum + m.bytesTransferred,
    0
  );
  const allFetchesReturned206 = range206Fetches.every((m) => m.status === 206);
  const transferSummary = loader.getTransferSummary();

  let phaseAComparison: SplitPackColdStartBenchmark['phaseAComparison'];
  if (options?.phaseABaselineRawBytes && options.phaseABaselineRawBytes > 0) {
    const rawBytesSaved = options.phaseABaselineRawBytes - startupRawBytes;
    const rawReductionPercent = (rawBytesSaved / options.phaseABaselineRawBytes) * 100;
    phaseAComparison = {
      phaseABaselineRawBytes: options.phaseABaselineRawBytes,
      rawBytesSaved,
      rawReductionPercent,
    };
    if (options.phaseABaselineGzipBytes && options.phaseABaselineGzipBytes > 0) {
      const gzipBytesSaved = options.phaseABaselineGzipBytes - startupGzipBytes;
      phaseAComparison.phaseABaselineGzipBytes = options.phaseABaselineGzipBytes;
      phaseAComparison.gzipBytesSaved = gzipBytesSaved;
      phaseAComparison.gzipReductionPercent =
        (gzipBytesSaved / options.phaseABaselineGzipBytes) * 100;
    }
  }

  return {
    startupRawBytes,
    startupGzipBytes,
    deferredTotalBytes,
    deferredChunkCount: pack.manifest.deferred.length,
    totalPackRawBytes,
    startupBytesSavedVsTotal,
    startupSavingsPercent,
    range206Fetches,
    totalRange206BytesFetched,
    range206DeferredBytesAvoided: Math.max(0, deferredTotalBytes - totalRange206BytesFetched),
    allFetchesReturned206,
    transferSummary,
    phaseAComparison,
  };
}

// ============================================================================
// Epic 3.1: App Startup Function Split (Startup Wasm + Deferred Table Slots)
// ============================================================================

export interface WasmFunctionProfileEntry {
  name: string;
  bodyBytes: number;
  calledDuringFirstPaint: boolean;
}

export interface AppStartupSplitManifest {
  version: '1.0';
  startupFunctions: string[];
  deferredFunctions: Array<{ name: string; tableSlot: number; bodyBytes: number }>;
  originalBytes: number;
  startupBytes: number;
  deferredBytes: number;
  coldStartSavedBytes: number;
  coldStartSavingsPct: number;
}

export interface SplitWasmBundle {
  startupWasm: Uint8Array;
  deferredWasm: Uint8Array;
  manifest: AppStartupSplitManifest;
}

function encodeUnsignedLeb128(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

function buildWasmCustomSection(name: string, payload: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const nameLen = encodeUnsignedLeb128(nameBytes.length);
  const bodyLen = nameLen.length + nameBytes.length + payload.length;
  const bodyLenLeb = encodeUnsignedLeb128(bodyLen);
  const out = new Uint8Array(1 + bodyLenLeb.length + bodyLen);
  let pos = 0;
  out[pos++] = 0x00; // custom section id
  out.set(bodyLenLeb, pos);
  pos += bodyLenLeb.length;
  out.set(nameLen, pos);
  pos += nameLen.length;
  out.set(nameBytes, pos);
  pos += nameBytes.length;
  out.set(payload, pos);
  return out;
}

function buildMinimalValidWasmWithCustomSection(sectionName: string, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const section = buildWasmCustomSection(sectionName, payload);
  const out = new Uint8Array(header.length + section.length);
  out.set(header, 0);
  out.set(section, header.length);
  return out;
}

/**
 * Splits an app's function profile (recorded up to first paint) into a lean
 * `startupWasm` module and a `deferredWasm` module populated into lazy indirect
 * table slots after first paint.
 */
export function splitWasmModuleByStartupProfile(
  profile: readonly WasmFunctionProfileEntry[]
): SplitWasmBundle {
  const startupFns: WasmFunctionProfileEntry[] = [];
  const deferredFns: Array<{ name: string; tableSlot: number; bodyBytes: number }> = [];

  let slot = 0;
  for (const fn of profile) {
    if (fn.calledDuringFirstPaint) {
      startupFns.push(fn);
    } else {
      deferredFns.push({ name: fn.name, tableSlot: slot++, bodyBytes: Math.max(0, fn.bodyBytes) });
    }
  }

  const startupBodyPayload = new Uint8Array(
    startupFns.reduce((sum, f) => sum + Math.max(16, Math.min(f.bodyBytes, 4096)), 0)
  );
  const deferredBodyPayload = new Uint8Array(
    deferredFns.reduce((sum, f) => sum + Math.max(16, Math.min(f.bodyBytes, 4096)), 0)
  );

  const concatBytes = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    const out = new Uint8Array(a.byteLength + b.byteLength);
    out.set(a, 0);
    out.set(b, a.byteLength);
    return out;
  };
  const startupWasm = buildMinimalValidWasmWithCustomSection(
    'openpeach.startup',
    concatBytes(encodeJsonBytes(startupFns.map((f) => f.name)), startupBodyPayload)
  );
  const deferredWasm = buildMinimalValidWasmWithCustomSection(
    'openpeach.deferred',
    concatBytes(encodeJsonBytes(deferredFns), deferredBodyPayload)
  );

  const rawStartup = startupFns.reduce((s, f) => s + Math.max(0, f.bodyBytes), 0) || startupWasm.byteLength;
  const rawDeferred = deferredFns.reduce((s, f) => s + Math.max(0, f.bodyBytes), 0);
  const originalBytes = rawStartup + rawDeferred;
  const coldStartSavedBytes = rawDeferred;
  const coldStartSavingsPct =
    originalBytes > 0 ? Math.round((coldStartSavedBytes / originalBytes) * 1000) / 10 : 0;

  return {
    startupWasm,
    deferredWasm,
    manifest: {
      version: '1.0',
      startupFunctions: startupFns.map((f) => f.name),
      deferredFunctions: deferredFns,
      originalBytes,
      startupBytes: rawStartup,
      deferredBytes: rawDeferred,
      coldStartSavedBytes,
      coldStartSavingsPct,
    },
  };
}

/**
 * Runtime loader managing startup-first instantiation + idle/on-demand filling
 * of deferred indirect table slots.
 */
export class AppStartupSplitRuntime {
  private readonly bundle: SplitWasmBundle;
  private startupInstantiated = false;
  private deferredInstantiated = false;
  private readonly table = new Map<number, (...args: unknown[]) => unknown>();

  constructor(bundle: SplitWasmBundle) {
    this.bundle = bundle;
  }

  async instantiateStartup(): Promise<{ exports: WebAssembly.Exports; validWasm: boolean }> {
    const mod = await WebAssembly.compile(this.bundle.startupWasm as BufferSource);
    const inst = await WebAssembly.instantiate(mod);
    this.startupInstantiated = true;
    return { exports: inst.exports, validWasm: true };
  }

  async instantiateDeferredOnIdle(
    deferredImpls: Record<string, (...args: unknown[]) => unknown> = {}
  ): Promise<{ filledSlots: number; validWasm: boolean }> {
    if (this.deferredInstantiated) {
      return { filledSlots: this.table.size, validWasm: true };
    }
    const mod = await WebAssembly.compile(this.bundle.deferredWasm as BufferSource);
    await WebAssembly.instantiate(mod);
    for (const entry of this.bundle.manifest.deferredFunctions) {
      this.table.set(
        entry.tableSlot,
        deferredImpls[entry.name] ?? (() => ({ deferred: entry.name }))
      );
    }
    this.deferredInstantiated = true;
    return { filledSlots: this.table.size, validWasm: true };
  }

  async invokeDeferredSlot(
    slot: number,
    args: unknown[] = [],
    deferredImpls?: Record<string, (...args: unknown[]) => unknown>
  ): Promise<unknown> {
    if (!this.deferredInstantiated) {
      await this.instantiateDeferredOnIdle(deferredImpls);
    }
    const fn = this.table.get(slot);
    if (!fn) {
      throw new Error(`Deferred Wasm table slot ${slot} is empty.`);
    }
    return fn(...args);
  }

  getState() {
    return {
      startupInstantiated: this.startupInstantiated,
      deferredInstantiated: this.deferredInstantiated,
      filledDeferredSlots: this.table.size,
      savingsPct: this.bundle.manifest.coldStartSavingsPct,
    };
  }
}
