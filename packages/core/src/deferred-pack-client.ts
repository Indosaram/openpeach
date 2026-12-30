/**
 * Browser-Safe HTTP Range Deferred Pack Loader (Phase B — GAP-4).
 *
 * Loads deferred runtime assets, system fonts, ICU/CLDR locale tables, and
 * Unicode tables on demand via RFC 9110 `Range: bytes=<start>-<end>` requests
 * against `/sdk/deferred-pack.bin`, while verifying both manifest-level SHA-256
 * version hashes and per-chunk SHA-256 integrity hashes via Web Crypto.
 *
 * Intentionally zero `node:*` imports so it bundles cleanly into
 * `packages/web/public/openpeach-browser-runtime-swiftui.js`.
 */

export type DeferredPackTier = 'startup' | 'deferred';

export type DeferredPackEntryKind = 'wasm' | 'sdk' | 'font' | 'icu' | 'unicode' | 'asset';

export interface DeferredPackEntry {
  name: string;
  tier: DeferredPackTier;
  kind?: DeferredPackEntryKind;
  contentType: string;
  offset: number;
  length: number;
  byteSize: number;
  sha256: string;
}

export interface DeferredPackManifest {
  version: string;
  generatedAt: string;
  packEndpoint: string;
  manifestSha256?: string;
  packSha256?: string;
  startupByteSize: number;
  startupGzipByteSize?: number;
  deferredByteSize: number;
  totalByteSize: number;
  startup: DeferredPackEntry[];
  deferred: DeferredPackEntry[];
}

export class DeferredPackVersionMismatchError extends Error {
  readonly code = 'DEFERRED_PACK_MANIFEST_MISMATCH' as const;
  readonly expectedSha256: string;
  readonly actualSha256: string;
  readonly source: 'manifest' | 'range-header';

  constructor(options: {
    expectedSha256: string;
    actualSha256: string;
    source: 'manifest' | 'range-header';
    detail?: string;
  }) {
    super(
      options.detail ??
        `Deferred pack manifest version mismatch (${options.source}): expected sha256=${options.expectedSha256}, received sha256=${options.actualSha256}`
    );
    this.name = 'DeferredPackVersionMismatchError';
    this.expectedSha256 = options.expectedSha256;
    this.actualSha256 = options.actualSha256;
    this.source = options.source;
  }
}

export class DeferredPackIntegrityError extends Error {
  readonly code = 'DEFERRED_PACK_CHUNK_CORRUPT' as const;
  readonly entryName: string;
  readonly expectedSha256: string;
  readonly actualSha256: string;

  constructor(options: {
    entryName: string;
    expectedSha256: string;
    actualSha256: string;
    detail?: string;
  }) {
    super(
      options.detail ??
        `Deferred pack chunk integrity check failed for "${options.entryName}": expected sha256=${options.expectedSha256}, actual sha256=${options.actualSha256}`
    );
    this.name = 'DeferredPackIntegrityError';
    this.entryName = options.entryName;
    this.expectedSha256 = options.expectedSha256;
    this.actualSha256 = options.actualSha256;
  }
}

export class DeferredPackRangeError extends Error {
  readonly code = 'DEFERRED_PACK_RANGE_ERROR' as const;
  readonly entryName: string;
  readonly status: number;

  constructor(entryName: string, status: number, detail?: string) {
    super(
      detail ??
        `Deferred pack HTTP Range request failed for "${entryName}" (HTTP ${status})`
    );
    this.name = 'DeferredPackRangeError';
    this.entryName = entryName;
    this.status = status;
  }
}

export interface DeferredPackFetchMetrics {
  entryName: string;
  status: number;
  rangeHeader: string;
  contentRange: string | null;
  bytesTransferred: number;
  entryByteLength: number;
  fromCache: boolean;
  rangeFallbackFullFetch: boolean;
  durationMs: number;
  verifiedSha256: string;
}

export interface DeferredPackTransferSummary {
  startupBytes: number;
  startupGzipBytes: number | null;
  deferredTotalBytes: number;
  totalPackBytes: number;
  deferredBytesFetchedOverNetwork: number;
  deferredChunksFetched: number;
  range206Count: number;
  cacheHitCount: number;
  fullFetchFallbackCount: number;
  initialBytesAvoided: number;
  initialSavingsRatio: number;
  startupPlusFetchedBytes: number;
}

export interface DeferredPackLoaderOptions {
  /** Base URL prepended to relative `manifestUrl` / `packUrl` (defaults to `''`). */
  baseUrl?: string;
  /** Manifest endpoint URL (defaults to `/sdk/manifest.json`). */
  manifestUrl?: string;
  /** Optional explicit deferred pack URL overriding `manifest.packEndpoint`. */
  packUrl?: string;
  /** Optional expected manifest SHA-256 hash; mismatches throw `DeferredPackVersionMismatchError`. */
  expectedManifestSha256?: string;
  /** Optional preloaded manifest object (skips network fetch on `loadManifest`). */
  manifest?: DeferredPackManifest;
  /** Optional custom `fetch` implementation for tests or workers. */
  fetchImpl?: typeof fetch;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Computes lowercase hex SHA-256 using Web Crypto (`crypto.subtle.digest`).
 */
export async function computeBrowserSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto crypto.subtle is unavailable for deferred pack SHA-256 verification.');
  }
  const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : bytes.slice().buffer;
  const digest = await subtle.digest('SHA-256', view);
  return bytesToHex(new Uint8Array(digest));
}

function resolvePackUrl(baseUrl: string, endpoint: string): string {
  if (/^https?:\/\//i.test(endpoint)) {
    return endpoint;
  }
  if (!baseUrl) {
    return endpoint;
  }
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const normalizedPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${normalizedBase}${normalizedPath}`;
}

export class DeferredPackLoader {
  private readonly baseUrl: string;
  private readonly manifestUrl: string;
  private readonly packUrlOverride?: string;
  private readonly expectedManifestSha256?: string;
  private readonly fetchFn: typeof fetch;
  private manifest: DeferredPackManifest | null;
  private cacheEpoch = 0;
  private manifestRequestSeq = 0;
  private appliedManifestSeq = 0;
  private inFlightManifest: Promise<DeferredPackManifest> | null = null;
  private readonly chunkCache = new Map<string, Uint8Array>();
  private readonly inFlight = new Map<string, Promise<Uint8Array>>();
  private readonly fetchHistory: DeferredPackFetchMetrics[] = [];
  private fullPackBytes: Uint8Array | null = null;
  private fullPackEpoch = -1;
  private rangeSupportKnown = false;
  private rangeFallbackDetected = false;
  private inFlightFullPack: Promise<Uint8Array> | null = null;
  private inFlightFullPackEpoch = -1;
  private inFlightRangeProbe: Promise<void> | null = null;
  private inFlightRangeProbeEpoch = -1;
  private resolveInFlightRangeProbe: (() => void) | null = null;

  constructor(options: DeferredPackLoaderOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.manifestUrl = options.manifestUrl ?? '/sdk/manifest.json';
    this.packUrlOverride = options.packUrl;
    this.expectedManifestSha256 = options.expectedManifestSha256;
    this.fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.manifest = options.manifest ?? null;
  }

  /**
   * Loads and validates the split SDK / deferred runtime pack manifest.
   * Throws `DeferredPackVersionMismatchError` when `expectedManifestSha256`
   * does not match the manifest's `manifestSha256`.
   */
  async loadManifest(options?: {
    expectedManifestSha256?: string;
    forceRefresh?: boolean;
  }): Promise<DeferredPackManifest> {
    if (!this.manifest && !options?.forceRefresh && this.inFlightManifest) {
      const shared = await this.inFlightManifest;
      const expectedHash = options?.expectedManifestSha256 ?? this.expectedManifestSha256;
      if (expectedHash) {
        const actualHash = shared.manifestSha256 ?? '';
        if (!actualHash || actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
          throw new DeferredPackVersionMismatchError({
            expectedSha256: expectedHash,
            actualSha256: actualHash || '<missing>',
            source: 'manifest',
          });
        }
      }
      return shared;
    }

    const doLoad = async (): Promise<DeferredPackManifest> => {
      const expectedHash = options?.expectedManifestSha256 ?? this.expectedManifestSha256;
      let candidate = this.manifest;
      let fetchedNew = false;
      let requestSeq = 0;

      if (!candidate || options?.forceRefresh) {
        requestSeq = ++this.manifestRequestSeq;
        const url = resolvePackUrl(this.baseUrl, this.manifestUrl);
        const res = await this.fetchFn(url, { method: 'GET' });
        if (!res.ok) {
          throw new Error(`Failed to fetch deferred pack manifest from ${url}: HTTP ${res.status}`);
        }
        const parsed = (await res.json()) as DeferredPackManifest;
        if (!parsed || !Array.isArray(parsed.deferred)) {
          throw new Error(`Invalid deferred pack manifest payload from ${url}`);
        }
        candidate = parsed;
        fetchedNew = true;
      }

      if (expectedHash) {
        const actualHash = candidate.manifestSha256 ?? '';
        if (!actualHash || actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
          throw new DeferredPackVersionMismatchError({
            expectedSha256: expectedHash,
            actualSha256: actualHash || '<missing>',
            source: 'manifest',
          });
        }
      }

      if (fetchedNew) {
        if (requestSeq < this.appliedManifestSeq && this.manifest !== null) {
          return this.manifest;
        }
        const prevHash = this.manifest?.manifestSha256?.toLowerCase() ?? '';
        const nextHash = candidate.manifestSha256?.toLowerCase() ?? '';
        if (this.manifest !== null && (!prevHash || !nextHash || prevHash !== nextHash)) {
          this.clearCache();
        }
        this.manifest = candidate;
        this.appliedManifestSeq = requestSeq;
      }

      return this.manifest!;
    };

    if (!this.manifest && !options?.forceRefresh) {
      const pending = doLoad();
      this.inFlightManifest = pending;
      try {
        return await pending;
      } finally {
        if (this.inFlightManifest === pending) {
          this.inFlightManifest = null;
        }
      }
    }
    return doLoad();
  }

  /** Returns the currently loaded manifest, or `null` if not yet fetched. */
  getManifest(): DeferredPackManifest | null {
    return this.manifest;
  }

  /** Lists all deferred entry names available in the loaded manifest. */
  listDeferredEntries(): DeferredPackEntry[] {
    return this.manifest ? [...this.manifest.deferred] : [];
  }

  /**
   * Fetches a single deferred chunk (font, ICU locale table, Unicode table,
   * app asset, or deferred SDK module) using HTTP `Range: bytes=<start>-<end>`,
   * verifying both manifest version hash and chunk SHA-256 before caching.
   */
  async fetchChunk(
    entryName: string,
    options?: { expectedManifestSha256?: string }
  ): Promise<Uint8Array> {
    const cached = this.chunkCache.get(entryName);
    if (cached) {
      const entry = this.manifest?.deferred.find((e) => e.name === entryName);
      this.fetchHistory.push({
        entryName,
        status: 304,
        rangeHeader: entry ? `bytes=${entry.offset}-${entry.offset + entry.length - 1}` : '',
        contentRange: null,
        bytesTransferred: 0,
        entryByteLength: cached.byteLength,
        fromCache: true,
        rangeFallbackFullFetch: false,
        durationMs: 0,
        verifiedSha256: entry?.sha256 ?? '',
      });
      return cached;
    }

    const existingPromise = this.inFlight.get(entryName);
    if (existingPromise) {
      return existingPromise;
    }

    const capturedEpoch = this.cacheEpoch;
    const task = this.fetchChunkUncached(entryName, capturedEpoch, options).finally(() => {
      if (this.inFlight.get(entryName) === task) {
        this.inFlight.delete(entryName);
      }
    });
    this.inFlight.set(entryName, task);
    return task;
  }

  private maybeReleaseFullPack(manifest: DeferredPackManifest, capturedEpoch: number): void {
    if (capturedEpoch !== this.cacheEpoch || this.fullPackBytes === null) {
      return;
    }
    if (manifest.deferred.length === 0) {
      this.fullPackBytes = null;
      this.fullPackEpoch = -1;
      return;
    }
    for (const item of manifest.deferred) {
      if (!this.chunkCache.has(item.name)) {
        return;
      }
    }
    this.fullPackBytes = null;
    this.fullPackEpoch = -1;
  }

  private consumeFullPackResponse(res: Response, capturedEpoch: number): Promise<Uint8Array> {
    const bodyPromise = res.arrayBuffer().then((buf) => {
      const bytes = new Uint8Array(buf);
      if (capturedEpoch === this.cacheEpoch) {
        this.fullPackBytes = bytes;
        this.fullPackEpoch = capturedEpoch;
      }
      return bytes;
    });
    const tracked = bodyPromise.finally(() => {
      if (this.inFlightFullPack === tracked) {
        this.inFlightFullPack = null;
        this.inFlightFullPackEpoch = -1;
      }
    });
    if (capturedEpoch === this.cacheEpoch) {
      this.inFlightFullPack = tracked;
      this.inFlightFullPackEpoch = capturedEpoch;
    }
    return tracked;
  }

  private startFullPackDownload(
    packUrl: string,
    entryName: string,
    expectedHash: string | undefined,
    capturedEpoch: number
  ): Promise<Uint8Array> {
    const downloadPromise = (async (): Promise<Uint8Array> => {
      const res = await this.fetchFn(packUrl, { method: 'GET' });
      const headerManifestHash = res.headers.get('x-openpeach-manifest-sha256');
      if (expectedHash && headerManifestHash) {
        if (headerManifestHash.toLowerCase() !== expectedHash.toLowerCase()) {
          throw new DeferredPackVersionMismatchError({
            expectedSha256: expectedHash,
            actualSha256: headerManifestHash,
            source: 'range-header',
          });
        }
      }
      if (res.status === 416 || (!res.ok && res.status !== 206) || res.status !== 200) {
        throw new DeferredPackRangeError(entryName, res.status);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (capturedEpoch === this.cacheEpoch) {
        this.fullPackBytes = bytes;
        this.fullPackEpoch = capturedEpoch;
      }
      return bytes;
    })();

    const tracked = downloadPromise.finally(() => {
      if (this.inFlightFullPack === tracked) {
        this.inFlightFullPack = null;
        this.inFlightFullPackEpoch = -1;
      }
    });
    if (capturedEpoch === this.cacheEpoch) {
      this.inFlightFullPack = tracked;
      this.inFlightFullPackEpoch = capturedEpoch;
    }
    return tracked;
  }

  private async extractAndVerifyFromFullPack(
    fullPack: Uint8Array,
    manifest: DeferredPackManifest,
    entry: DeferredPackEntry,
    capturedEpoch: number,
    options: {
      rangeHeader: string;
      contentRange: string | null;
      bytesTransferred: number;
      fromCache: boolean;
      rangeFallbackFullFetch: boolean;
      started: number;
    }
  ): Promise<Uint8Array> {
    if (entry.offset < 0 || entry.length < 0 || fullPack.byteLength < entry.offset + entry.length) {
      throw new DeferredPackIntegrityError({
        entryName: entry.name,
        expectedSha256: entry.sha256,
        actualSha256: '<truncated-200>',
        detail: `Deferred pack HTTP 200 fallback body too short for "${entry.name}": need ${entry.offset + entry.length} bytes, received ${fullPack.byteLength} bytes`,
      });
    }
    const chunkBytes = fullPack.slice(entry.offset, entry.offset + entry.length);
    const actualSha256 = await computeBrowserSha256Hex(chunkBytes);
    if (actualSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
      throw new DeferredPackIntegrityError({
        entryName: entry.name,
        expectedSha256: entry.sha256,
        actualSha256,
      });
    }

    if (capturedEpoch === this.cacheEpoch) {
      this.chunkCache.set(entry.name, chunkBytes);
      this.maybeReleaseFullPack(manifest, capturedEpoch);
    }
    this.fetchHistory.push({
      entryName: entry.name,
      status: 200,
      rangeHeader: options.rangeHeader,
      contentRange: options.contentRange,
      bytesTransferred: options.bytesTransferred,
      entryByteLength: chunkBytes.byteLength,
      fromCache: options.fromCache,
      rangeFallbackFullFetch: options.rangeFallbackFullFetch,
      durationMs: Math.max(0, nowMs() - options.started),
      verifiedSha256: actualSha256,
    });

    return chunkBytes;
  }

  private async fetchChunkUncached(
    entryName: string,
    capturedEpoch: number,
    options?: { expectedManifestSha256?: string }
  ): Promise<Uint8Array> {
    const started = nowMs();
    const manifest = await this.loadManifest({
      expectedManifestSha256: options?.expectedManifestSha256,
    });

    const entry = manifest.deferred.find((item) => item.name === entryName);
    if (!entry) {
      throw new Error(
        `Deferred pack entry "${entryName}" not found in manifest (available: ${manifest.deferred.map((e) => e.name).join(', ')})`
      );
    }

    const rangeStart = entry.offset;
    const rangeEnd = entry.offset + entry.length - 1;
    const rangeHeader = `bytes=${rangeStart}-${rangeEnd}`;
    const packUrl = resolvePackUrl(
      this.baseUrl,
      this.packUrlOverride ?? manifest.packEndpoint
    );
    const expectedHash =
      options?.expectedManifestSha256 ??
      this.expectedManifestSha256 ??
      manifest.manifestSha256;

    // Wait for an active initial Range-support probe so concurrent cold-start requests
    // coalesce onto a single HTTP 200 full-pack download when Range is stripped.
    while (
      !this.rangeSupportKnown &&
      this.inFlightRangeProbe !== null &&
      this.inFlightRangeProbeEpoch === capturedEpoch &&
      capturedEpoch === this.cacheEpoch
    ) {
      await this.inFlightRangeProbe;
    }

    // Fast path: full pack already cached for this epoch from a prior HTTP 200 fallback.
    if (
      this.fullPackBytes !== null &&
      this.fullPackEpoch === capturedEpoch &&
      capturedEpoch === this.cacheEpoch
    ) {
      return this.extractAndVerifyFromFullPack(
        this.fullPackBytes,
        manifest,
        entry,
        capturedEpoch,
        {
          rangeHeader,
          contentRange: null,
          bytesTransferred: 0,
          fromCache: true,
          rangeFallbackFullFetch: false,
          started,
        }
      );
    }

    // Coalesce onto an in-flight HTTP 200 full-pack download for this epoch.
    if (
      this.inFlightFullPack !== null &&
      this.inFlightFullPackEpoch === capturedEpoch &&
      capturedEpoch === this.cacheEpoch
    ) {
      const fullPack = await this.inFlightFullPack;
      return this.extractAndVerifyFromFullPack(
        fullPack,
        manifest,
        entry,
        capturedEpoch,
        {
          rangeHeader,
          contentRange: null,
          bytesTransferred: 0,
          fromCache: true,
          rangeFallbackFullFetch: false,
          started,
        }
      );
    }

    // If HTTP 200 fallback was already detected for this epoch (e.g., retry after a dropped
    // connection), start one coalesced full-pack download instead of K simultaneous requests.
    if (this.rangeFallbackDetected && capturedEpoch === this.cacheEpoch) {
      const fullPack = await this.startFullPackDownload(
        packUrl,
        entryName,
        expectedHash,
        capturedEpoch
      );
      return this.extractAndVerifyFromFullPack(
        fullPack,
        manifest,
        entry,
        capturedEpoch,
        {
          rangeHeader,
          contentRange: null,
          bytesTransferred: fullPack.byteLength,
          fromCache: false,
          rangeFallbackFullFetch: true,
          started,
        }
      );
    }

    let resolveProbe: (() => void) | null = null;
    let probePromise: Promise<void> | null = null;
    if (
      !this.rangeSupportKnown &&
      this.inFlightRangeProbe === null &&
      capturedEpoch === this.cacheEpoch
    ) {
      probePromise = new Promise<void>((resolve) => {
        resolveProbe = resolve;
      });
      this.inFlightRangeProbe = probePromise;
      this.inFlightRangeProbeEpoch = capturedEpoch;
      this.resolveInFlightRangeProbe = resolveProbe;
    }

    const releaseProbe = (): void => {
      if (probePromise && this.inFlightRangeProbe === probePromise) {
        this.inFlightRangeProbe = null;
        this.inFlightRangeProbeEpoch = -1;
        this.resolveInFlightRangeProbe = null;
      }
      if (resolveProbe) {
        const fn = resolveProbe;
        resolveProbe = null;
        fn();
      }
    };

    try {
      const res = await this.fetchFn(packUrl, {
        method: 'GET',
        headers: {
          Range: rangeHeader,
        },
      });

      // Verify manifest hash header if server sends it (catches mid-session manifest drift)
      const headerManifestHash = res.headers.get('x-openpeach-manifest-sha256');
      if (expectedHash && headerManifestHash) {
        if (headerManifestHash.toLowerCase() !== expectedHash.toLowerCase()) {
          throw new DeferredPackVersionMismatchError({
            expectedSha256: expectedHash,
            actualSha256: headerManifestHash,
            source: 'range-header',
          });
        }
      }

      if (res.status === 416 || (!res.ok && res.status !== 206)) {
        throw new DeferredPackRangeError(entryName, res.status);
      }

      if (res.status === 206) {
        if (capturedEpoch === this.cacheEpoch) {
          this.rangeSupportKnown = true;
        }
        releaseProbe();

        const rawBytes = new Uint8Array(await res.arrayBuffer());
        if (rawBytes.byteLength !== entry.length) {
          throw new DeferredPackIntegrityError({
            entryName,
            expectedSha256: entry.sha256,
            actualSha256: '<length-mismatch>',
            detail: `Deferred pack HTTP 206 slice length mismatch for "${entryName}": expected ${entry.length} bytes, received ${rawBytes.byteLength} bytes`,
          });
        }

        const actualSha256 = await computeBrowserSha256Hex(rawBytes);
        if (actualSha256.toLowerCase() !== entry.sha256.toLowerCase()) {
          throw new DeferredPackIntegrityError({
            entryName,
            expectedSha256: entry.sha256,
            actualSha256,
          });
        }

        if (capturedEpoch === this.cacheEpoch) {
          this.chunkCache.set(entryName, rawBytes);
        }
        this.fetchHistory.push({
          entryName,
          status: res.status,
          rangeHeader,
          contentRange: res.headers.get('content-range'),
          bytesTransferred: rawBytes.byteLength,
          entryByteLength: rawBytes.byteLength,
          fromCache: false,
          rangeFallbackFullFetch: false,
          durationMs: Math.max(0, nowMs() - started),
          verifiedSha256: actualSha256,
        });

        return rawBytes;
      }

      if (res.status === 200) {
        // Server/proxy ignored Range header and sent full pack: cache & coalesce across chunks.
        const fullPackPromise = this.consumeFullPackResponse(res, capturedEpoch);
        if (capturedEpoch === this.cacheEpoch) {
          this.rangeSupportKnown = true;
          this.rangeFallbackDetected = true;
        }
        releaseProbe();

        const fullPack = await fullPackPromise;
        return this.extractAndVerifyFromFullPack(
          fullPack,
          manifest,
          entry,
          capturedEpoch,
          {
            rangeHeader,
            contentRange: res.headers.get('content-range'),
            bytesTransferred: fullPack.byteLength,
            fromCache: false,
            rangeFallbackFullFetch: true,
            started,
          }
        );
      }

      throw new DeferredPackRangeError(entryName, res.status);
    } finally {
      releaseProbe();
    }
  }

  /** Fetches a deferred JSON chunk (e.g. `ICULocaleData`, `MapKit`) and parses it. */
  async fetchJson<T = unknown>(
    entryName: string,
    options?: { expectedManifestSha256?: string }
  ): Promise<T> {
    const bytes = await this.fetchChunk(entryName, options);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  }

  /** Fetches a deferred font binary chunk by name (e.g. `font:Inter-Variable.ttf`). */
  async fetchFont(
    entryName: string,
    options?: { expectedManifestSha256?: string }
  ): Promise<Uint8Array> {
    return this.fetchChunk(entryName, options);
  }

  /** Returns all recorded fetch metrics for observability and test assertions. */
  getFetchHistory(): DeferredPackFetchMetrics[] {
    return [...this.fetchHistory];
  }

  /**
   * Computes a cold-start & HTTP Range 206 transfer summary comparing startup
   * core bytes against total pack bytes and on-demand deferred bytes fetched.
   */
  getTransferSummary(): DeferredPackTransferSummary {
    const startupBytes = this.manifest?.startupByteSize ?? 0;
    const startupGzipBytes = this.manifest?.startupGzipByteSize ?? null;
    const deferredTotalBytes = this.manifest?.deferredByteSize ?? 0;
    const totalPackBytes = this.manifest?.totalByteSize ?? startupBytes + deferredTotalBytes;

    let deferredBytesFetchedOverNetwork = 0;
    let range206Count = 0;
    let cacheHitCount = 0;
    let fullFetchFallbackCount = 0;
    const uniqueFetched = new Set<string>();

    for (const metric of this.fetchHistory) {
      uniqueFetched.add(metric.entryName);
      if (metric.fromCache) {
        cacheHitCount += 1;
      } else {
        deferredBytesFetchedOverNetwork += metric.bytesTransferred;
        if (metric.status === 206) {
          range206Count += 1;
        }
        if (metric.rangeFallbackFullFetch) {
          fullFetchFallbackCount += 1;
        }
      }
    }

    const initialBytesAvoided = Math.max(0, totalPackBytes - startupBytes);
    const initialSavingsRatio = totalPackBytes > 0 ? initialBytesAvoided / totalPackBytes : 0;

    return {
      startupBytes,
      startupGzipBytes,
      deferredTotalBytes,
      totalPackBytes,
      deferredBytesFetchedOverNetwork,
      deferredChunksFetched: uniqueFetched.size,
      range206Count,
      cacheHitCount,
      fullFetchFallbackCount,
      initialBytesAvoided,
      initialSavingsRatio,
      startupPlusFetchedBytes: startupBytes + deferredBytesFetchedOverNetwork,
    };
  }

  /** Clears the in-memory verified chunk cache and invalidates in-flight fetches. */
  clearCache(): void {
    this.cacheEpoch += 1;
    this.chunkCache.clear();
    this.inFlight.clear();
    this.fullPackBytes = null;
    this.fullPackEpoch = -1;
    this.rangeSupportKnown = false;
    this.rangeFallbackDetected = false;
    this.inFlightFullPack = null;
    this.inFlightFullPackEpoch = -1;
    const resolveProbe = this.resolveInFlightRangeProbe;
    this.inFlightRangeProbe = null;
    this.inFlightRangeProbeEpoch = -1;
    this.resolveInFlightRangeProbe = null;
    if (resolveProbe) {
      resolveProbe();
    }
  }
}
