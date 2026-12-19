/**
 * OpenPeach QA — Deterministic Network Replay Tape (Peach Section 06)
 *
 * Records and deterministically replays HTTP responses keyed by
 * `(method, normalizedUrl, requestBodyHash)` (bodies of GET/HEAD are ignored),
 * tracks cache hits/misses, provides a drop-in `fetch` wrapper and global `fetch`
 * interceptor (zero live network calls during benchmark runs), and serializes cleanly
 * to deterministic JSON fixtures for CI pipelines.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface RecordedResponse {
  status: number;
  statusText?: string;
  headers: Record<string, string>;
  /** Response text, or the bytes in base64 when `bodyEncoding` is 'base64' (images, binaries). */
  body: string;
  bodyEncoding?: 'base64';
  recordedAt?: string;
}

export interface RecordResponseInput {
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  body: string;
  bodyEncoding?: 'base64';
  recordedAt?: string;
}

export interface NetworkReplayEntry {
  method: string;
  url: string;
  /**
   * Hash of the request body the response was recorded for. Absent for
   * body-less requests and for tapes recorded before body hashing; such
   * entries match any body for their `(method, url)`.
   */
  requestBodyHash?: string;
  response: RecordedResponse;
}

/** Request body as accepted by the tape: raw text/bytes, or a precomputed hash. */
export type ReplayRequestBody = string | Uint8Array | ArrayBuffer;

export interface NetworkReplayStats {
  hits: number;
  misses: number;
  recordedCount: number;
}

export interface SerializedNetworkReplayTape {
  version: 1;
  entries: NetworkReplayEntry[];
}

export interface ReplayFetchOptions {
  /** Fallback fetch implementation when a request is not on the tape. */
  fallbackFetch?: typeof fetch;
  /** When true and `fallbackFetch` is provided, records misses onto the tape. */
  recordOnMiss?: boolean;
  /** When true (default if no `fallbackFetch`), throws `NetworkReplayMissError` on cache miss. */
  strict?: boolean;
}

export class NetworkReplayMissError extends Error {
  readonly code = 'NETWORK_REPLAY_MISS';
  readonly method: string;
  readonly url: string;
  readonly normalizedUrl: string;

  constructor(method: string, url: string, normalizedUrl: string) {
    super(`NetworkReplayTape miss: unrecorded request ${method} ${normalizedUrl}`);
    this.name = 'NetworkReplayMissError';
    this.method = method;
    this.url = url;
    this.normalizedUrl = normalizedUrl;
  }
}

function cloneResponse(res: RecordedResponse): RecordedResponse {
  return {
    status: res.status,
    ...(res.statusText !== undefined ? { statusText: res.statusText } : {}),
    headers: { ...res.headers },
    body: res.body,
    ...(res.bodyEncoding !== undefined ? { bodyEncoding: res.bodyEncoding } : {}),
    ...(res.recordedAt !== undefined ? { recordedAt: res.recordedAt } : {}),
  };
}

/** Text-like media types are kept as text on the tape; anything else is stored as base64 bytes. */
function isTextContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  return type.startsWith('text/') || /(^|[/+])(json|xml|javascript|x-www-form-urlencoded)$/.test(type);
}

function normalizeMethod(method: string): string {
  return method.trim().toUpperCase();
}

/** Locale-independent ordering by Unicode code point. */
function compareCodePoints(a: string, b: string): number {
  const ai = a[Symbol.iterator]();
  const bi = b[Symbol.iterator]();
  for (;;) {
    const an = ai.next();
    const bn = bi.next();
    if (an.done || bn.done) return an.done ? (bn.done ? 0 : -1) : 1;
    const diff = an.value.codePointAt(0)! - bn.value.codePointAt(0)!;
    if (diff !== 0) return diff;
  }
}

/**
 * Hashes a request body for replay keying. GET/HEAD bodies and empty bodies
 * yield `undefined` (the request is keyed on method + URL only).
 */
export function hashReplayRequestBody(
  method: string,
  body: ReplayRequestBody | null | undefined
): string | undefined {
  const normalizedMethod = normalizeMethod(method);
  if (body == null || normalizedMethod === 'GET' || normalizedMethod === 'HEAD') {
    return undefined;
  }
  const bytes =
    typeof body === 'string'
      ? new TextEncoder().encode(body)
      : body instanceof Uint8Array
        ? body
        : new Uint8Array(body);
  if (bytes.byteLength === 0) return undefined;
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

/**
 * Reads a fetch request body for hashing without consuming it. Streams and
 * FormData (random multipart boundary) cannot be hashed deterministically and
 * return `undefined`.
 */
async function readFetchBody(
  input: string | URL | Request,
  init: RequestInit | undefined
): Promise<Uint8Array | string | undefined> {
  const body = init?.body;
  if (body == null) {
    if (typeof input !== 'string' && !(input instanceof URL) && input.body) {
      return new Uint8Array(await input.clone().arrayBuffer());
    }
    return undefined;
  }
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return undefined;
}

/**
 * Normalizes a request URL for deterministic replay matching:
 * - Lowercases scheme and hostname for absolute URLs
 * - Strips default ports (`:80` for http, `:443` for https)
 * - Strips hash fragments (`#...`)
 * - Sorts query string parameters by code point on `(key, value)`
 * - Always writes the root path as `/` (`https://a.test` === `https://a.test/`)
 * - Preserves relative paths (e.g. `/v1/tasks?b=2&a=1` -> `/v1/tasks?a=1&b=2`)
 */
export function normalizeReplayUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);

  try {
    const parsed = isAbsolute
      ? new URL(trimmed)
      : new URL(trimmed, 'http://openpeach.local');

    parsed.hash = '';

    const params = Array.from(parsed.searchParams.entries()).sort((a, b) => {
      const keyCmp = compareCodePoints(a[0], b[0]);
      return keyCmp !== 0 ? keyCmp : compareCodePoints(a[1], b[1]);
    });
    const sortedSearch =
      params.length > 0 ? `?${new URLSearchParams(params).toString()}` : '';

    if (!isAbsolute) {
      return `${parsed.pathname}${sortedSearch}`;
    }

    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    const isDefaultPort =
      (protocol === 'http:' && parsed.port === '80') ||
      (protocol === 'https:' && parsed.port === '443');
    const portPart = parsed.port && !isDefaultPort ? `:${parsed.port}` : '';
    return `${protocol}//${host}${portPart}${parsed.pathname}${sortedSearch}`;
  } catch {
    return trimmed;
  }
}

/** One `installGlobalFetch` call, linked to the install stacked directly on top of it. */
interface GlobalFetchInstall {
  readonly interceptor: typeof fetch;
  /** The fetch this install replaced; restored when it is unlinked while on top. */
  previous: typeof fetch;
  successor: GlobalFetchInstall | null;
}

/** Unrestored installs keyed by their interceptor, so a new install can find the one it covers. */
const activeGlobalFetchInstalls = new WeakMap<typeof fetch, GlobalFetchInstall>();

export class NetworkReplayTape {
  private readonly entries = new Map<string, NetworkReplayEntry>();
  /** `method url` -> keys of every entry recorded for that request line. */
  private readonly keysByRequestLine = new Map<string, Set<string>>();
  private hits = 0;
  private misses = 0;

  constructor(initialEntries: NetworkReplayEntry[] = []) {
    for (const entry of initialEntries) {
      this.store(entry.method, entry.url, entry.requestBodyHash, entry.response);
    }
  }

  static makeKey(method: string, url: string, requestBodyHash?: string): string {
    const requestLine = `${normalizeMethod(method)} ${normalizeReplayUrl(url)}`;
    return requestBodyHash ? `${requestLine} body:${requestBodyHash}` : requestLine;
  }

  /**
   * Records (or overwrites) a deterministic HTTP response for
   * `(method, normalizedUrl, requestBody)`. Omit `requestBody` for body-less
   * requests; such an entry answers any body for its `(method, url)`.
   */
  record(
    method: string,
    url: string,
    response: RecordResponseInput,
    requestBody?: ReplayRequestBody | null
  ): void {
    this.store(method, url, hashReplayRequestBody(method, requestBody), response);
  }

  private store(
    method: string,
    url: string,
    requestBodyHash: string | undefined,
    response: RecordResponseInput
  ): void {
    const normalizedMethod = normalizeMethod(method);
    const normalizedUrl = normalizeReplayUrl(url);
    const key = NetworkReplayTape.makeKey(normalizedMethod, normalizedUrl, requestBodyHash);
    const requestLine = NetworkReplayTape.makeKey(normalizedMethod, normalizedUrl);
    const normalizedResponse: RecordedResponse = cloneResponse({
      status: response.status,
      ...(response.statusText !== undefined ? { statusText: response.statusText } : {}),
      headers: { ...(response.headers ?? {}) },
      body: response.body,
      ...(response.bodyEncoding !== undefined ? { bodyEncoding: response.bodyEncoding } : {}),
      ...(response.recordedAt !== undefined ? { recordedAt: response.recordedAt } : {}),
    });

    this.entries.set(key, {
      method: normalizedMethod,
      url: normalizedUrl,
      ...(requestBodyHash !== undefined ? { requestBodyHash } : {}),
      response: normalizedResponse,
    });
    let keys = this.keysByRequestLine.get(requestLine);
    if (!keys) {
      keys = new Set();
      this.keysByRequestLine.set(requestLine, keys);
    }
    keys.add(key);
  }

  /**
   * Resolution order: exact body match, then a body-less entry for the same
   * `(method, url)` (also what pre-body-hash tapes contain), then — only when
   * the caller supplied no body — the single entry recorded for that request line.
   */
  private lookup(
    method: string,
    url: string,
    requestBody: ReplayRequestBody | null | undefined
  ): NetworkReplayEntry | undefined {
    const requestBodyHash = hashReplayRequestBody(method, requestBody);
    const requestLine = NetworkReplayTape.makeKey(method, url);
    if (requestBodyHash !== undefined) {
      const exact = this.entries.get(`${requestLine} body:${requestBodyHash}`);
      if (exact) return exact;
    }
    const bodyless = this.entries.get(requestLine);
    if (bodyless) return bodyless;
    if (requestBodyHash === undefined) {
      const keys = this.keysByRequestLine.get(requestLine);
      if (keys?.size === 1) return this.entries.get(keys.values().next().value!);
    }
    return undefined;
  }

  /**
   * Convenience helper to record a JSON response payload with `content-type: application/json`.
   */
  recordJson(
    method: string,
    url: string,
    jsonBody: unknown,
    options: {
      status?: number;
      statusText?: string;
      headers?: Record<string, string>;
      recordedAt?: string;
      requestBody?: ReplayRequestBody;
    } = {}
  ): void {
    this.record(method, url, {
      status: options.status ?? 200,
      ...(options.statusText !== undefined ? { statusText: options.statusText } : {}),
      headers: {
        'content-type': 'application/json',
        ...(options.headers ?? {}),
      },
      body: JSON.stringify(jsonBody),
      ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
    }, options.requestBody);
  }

  /**
   * Checks whether a response is recorded for `(method, url, requestBody)` without modifying hit/miss stats.
   */
  has(method: string, url: string, requestBody?: ReplayRequestBody | null): boolean {
    return this.lookup(method, url, requestBody) !== undefined;
  }

  /**
   * Replays the recorded response for `(method, url, requestBody)`, updating hit/miss counters.
   * Returns `null` on cache miss.
   */
  replay(
    method: string,
    url: string,
    requestBody?: ReplayRequestBody | null
  ): RecordedResponse | null {
    const entry = this.lookup(method, url, requestBody);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    this.hits += 1;
    return cloneResponse(entry.response);
  }

  /**
   * Replays the recorded response for `(method, url)` or throws `NetworkReplayMissError` (strict CI mode).
   */
  replayOrThrow(
    method: string,
    url: string,
    requestBody?: ReplayRequestBody | null
  ): RecordedResponse {
    const res = this.replay(method, url, requestBody);
    if (!res) {
      throw new NetworkReplayMissError(
        normalizeMethod(method),
        url,
        normalizeReplayUrl(url)
      );
    }
    return res;
  }

  /**
   * Returns a drop-in `fetch`-compatible function backed by this replay tape.
   */
  createFetch(options: ReplayFetchOptions = {}): typeof fetch {
    const strict = options.strict ?? !options.fallbackFetch;

    return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const method =
        init?.method ??
        (typeof input !== 'string' && !(input instanceof URL) ? input.method : undefined) ??
        'GET';

      const requestBody = await readFetchBody(input, init);
      const replayed = this.replay(method, url, requestBody);
      if (replayed) {
        const body = replayed.bodyEncoding === 'base64' ? Buffer.from(replayed.body, 'base64') : replayed.body;
        return new Response(body, {
          status: replayed.status,
          statusText: replayed.statusText,
          headers: replayed.headers,
        });
      }

      if (options.fallbackFetch) {
        const liveRes = await options.fallbackFetch(input, init);
        if (options.recordOnMiss) {
          const headersObj: Record<string, string> = {};
          liveRes.headers.forEach((value, key) => {
            headersObj[key] = value;
          });
          const binary = !isTextContentType(liveRes.headers.get('content-type'));
          const body = binary
            ? Buffer.from(await liveRes.clone().arrayBuffer()).toString('base64')
            : await liveRes.clone().text();
          this.record(method, url, {
            status: liveRes.status,
            statusText: liveRes.statusText,
            headers: headersObj,
            body,
            ...(binary ? { bodyEncoding: 'base64' as const } : {}),
          }, requestBody);
        }
        return liveRes;
      }

      if (strict) {
        throw new NetworkReplayMissError(
          normalizeMethod(method),
          url,
          normalizeReplayUrl(url)
        );
      }

      return new Response('', { status: 404, statusText: 'Not Recorded' });
    }) as typeof fetch;
  }

  /**
   * Installs this replay tape on `globalThis.fetch` (strict offline mode by default)
   * and returns a restore function that reinstates the `globalThis.fetch` that was
   * current at install time. Restores may run in any order: restoring an install that
   * another install sits on top of hands its previous fetch to that successor instead
   * of reassigning `globalThis.fetch`, and a fetch assigned outside the tape is kept.
   */
  installGlobalFetch(options: ReplayFetchOptions = {}): () => void {
    const install: GlobalFetchInstall = {
      interceptor: this.createFetch({
        strict: options.strict ?? !options.fallbackFetch,
        ...options,
      }),
      previous: globalThis.fetch,
      successor: null,
    };
    const predecessor = activeGlobalFetchInstalls.get(install.previous);
    if (predecessor) predecessor.successor = install;
    activeGlobalFetchInstalls.set(install.interceptor, install);
    globalThis.fetch = install.interceptor;

    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      activeGlobalFetchInstalls.delete(install.interceptor);
      const below = activeGlobalFetchInstalls.get(install.previous);
      if (below?.successor === install) below.successor = install.successor;
      if (install.successor) {
        install.successor.previous = install.previous;
      } else if (globalThis.fetch === install.interceptor) {
        globalThis.fetch = install.previous;
      }
    };
  }

  /**
   * Executes `fn` with `globalThis.fetch` intercepted by this tape and restores it in `finally`.
   */
  async withGlobalFetch<T>(
    fn: () => Promise<T> | T,
    options: ReplayFetchOptions = {}
  ): Promise<T> {
    const restore = this.installGlobalFetch(options);
    try {
      return await fn();
    } finally {
      restore();
    }
  }

  getStats(): NetworkReplayStats {
    return {
      hits: this.hits,
      misses: this.misses,
      recordedCount: this.entries.size,
    };
  }

  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
  }

  clear(): void {
    this.entries.clear();
    this.keysByRequestLine.clear();
    this.resetStats();
  }

  /**
   * Produces a plain object representation with deterministically sorted entries.
   */
  toObject(): SerializedNetworkReplayTape {
    const sortedKeys = Array.from(this.entries.keys()).sort(compareCodePoints);
    const entries = sortedKeys.map((key) => {
      const entry = this.entries.get(key)!;
      return {
        method: entry.method,
        url: entry.url,
        ...(entry.requestBodyHash !== undefined
          ? { requestBodyHash: entry.requestBodyHash }
          : {}),
        response: cloneResponse(entry.response),
      };
    });
    return {
      version: 1,
      entries,
    };
  }

  /**
   * Serializes the tape to deterministic pretty-printed JSON for CI fixture storage.
   */
  toJSON(): string {
    return JSON.stringify(this.toObject(), null, 2);
  }

  /**
   * Writes the serialized deterministic JSON fixture to disk.
   */
  saveToFile(filePath: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${this.toJSON()}\n`, 'utf8');
  }

  static fromObject(data: SerializedNetworkReplayTape): NetworkReplayTape {
    if (!data || data.version !== 1 || !Array.isArray(data.entries)) {
      throw new Error('NetworkReplayTape.fromObject: invalid serialized tape format');
    }
    return new NetworkReplayTape(data.entries);
  }

  static fromJSON(json: string): NetworkReplayTape {
    const parsed = JSON.parse(json) as SerializedNetworkReplayTape;
    return NetworkReplayTape.fromObject(parsed);
  }

  /**
   * Loads a serialized deterministic replay fixture JSON file from disk.
   */
  static loadFromFile(filePath: string): NetworkReplayTape {
    const raw = fs.readFileSync(filePath, 'utf8');
    return NetworkReplayTape.fromJSON(raw);
  }
}
