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
  /** Optional lowercase header subset that must match incoming request headers. */
  matchHeaders?: Record<string, string>;
  /** Optional GraphQL operation name matched against POST JSON body (`operationName` or query name). */
  graphqlOperation?: string;
  response: RecordedResponse;
}

export interface NetworkReplayMatchOptions {
  matchHeaders?: Record<string, string>;
  graphqlOperation?: string;
}

export interface NetworkFaultRule {
  /** Substring or RegExp matched against the normalized request URL. */
  urlPattern: string | RegExp;
  /** Optional HTTP method filter (e.g. `'GET'`, `'POST'`). */
  method?: string;
  /** Optional artificial latency delay in ms before returning or failing. */
  delayMs?: number;
  /** Override HTTP status code returned by the fault. */
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: string;
  /** When truthy, rejects the request with a network `TypeError` (or custom message). */
  networkError?: boolean | string;
  /** Optional limit on how many requests this fault triggers before expiring. */
  times?: number;
}

export interface WebSocketTapeFrame {
  direction: 'server' | 'client';
  data: string;
  delayMs?: number;
  /** When set, server emits this frame only in response to a matching client message (exact or regex). */
  onClientMessage?: string;
}

export interface WebSocketReplayEntry {
  url: string;
  protocols?: string[];
  frames: WebSocketTapeFrame[];
  closeCode?: number;
  closeReason?: string;
}

/** Request body as accepted by the tape: raw text/bytes, URLSearchParams, or FormData. */
export type ReplayRequestBody = string | Uint8Array | ArrayBuffer | FormData | URLSearchParams;

export interface NetworkReplayStats {
  hits: number;
  misses: number;
  recordedCount: number;
}

export interface SerializedNetworkReplayTape {
  version: 1;
  entries: NetworkReplayEntry[];
  webSockets?: WebSocketReplayEntry[];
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
 * Deterministically canonicalizes `FormData` without random multipart boundaries
 * so identical field sets produce identical hashes across runs.
 */
function serializeFormDataCanonical(formData: FormData): string {
  const entries: Array<[string, string]> = [];
  formData.forEach((value, key) => {
    if (typeof value === 'string') {
      entries.push([key, `s:${value}`]);
    } else {
      const fileLike = value as Blob & { name?: string };
      entries.push([
        key,
        `b:${typeof fileLike.name === 'string' ? fileLike.name : ''}:${fileLike.type ?? ''}:${fileLike.size ?? 0}`,
      ]);
    }
  });
  entries.sort((a, b) => {
    const k = compareCodePoints(a[0], b[0]);
    return k !== 0 ? k : compareCodePoints(a[1], b[1]);
  });
  return `formdata:${JSON.stringify(entries)}`;
}

function normalizeHeaderMap(
  headers: HeadersInit | Record<string, string> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key.trim().toLowerCase()] = value.trim();
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[String(k).trim().toLowerCase()] = String(v).trim();
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) {
      out[k.trim().toLowerCase()] = String(v).trim();
    }
  }
  return out;
}

function extractRequestHeaders(
  input: string | URL | Request,
  init: RequestInit | undefined
): Record<string, string> {
  const base =
    typeof input !== 'string' && !(input instanceof URL)
      ? normalizeHeaderMap(input.headers)
      : {};
  const override = normalizeHeaderMap(init?.headers);
  return { ...base, ...override };
}

/**
 * Extracts a GraphQL operation name from a JSON request body (`operationName`
 * or `query|mutation|subscription <Name>`).
 */
export function extractGraphqlOperationName(
  body: ReplayRequestBody | null | undefined
): string | undefined {
  if (body == null) return undefined;
  let text: string | null = null;
  if (typeof body === 'string') {
    text = body;
  } else if (body instanceof Uint8Array) {
    text = new TextDecoder().decode(body);
  } else if (body instanceof ArrayBuffer) {
    text = new TextDecoder().decode(new Uint8Array(body));
  }
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as { operationName?: unknown; query?: unknown };
    if (typeof parsed.operationName === 'string' && parsed.operationName.trim().length > 0) {
      return parsed.operationName.trim();
    }
    if (typeof parsed.query === 'string') {
      const m = /\b(?:query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(parsed.query);
      if (m?.[1]) return m[1];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Hashes a request body for replay keying. GET/HEAD bodies and empty bodies
 * yield `undefined` (the request is keyed on method + URL only).
 * Supports string, Uint8Array, ArrayBuffer, URLSearchParams, and FormData.
 */
export function hashReplayRequestBody(
  method: string,
  body: ReplayRequestBody | null | undefined
): string | undefined {
  const normalizedMethod = normalizeMethod(method);
  if (body == null || normalizedMethod === 'GET' || normalizedMethod === 'HEAD') {
    return undefined;
  }
  let bytes: Uint8Array;
  if (typeof body === 'string') {
    bytes = new TextEncoder().encode(body);
  } else if (body instanceof URLSearchParams) {
    bytes = new TextEncoder().encode(body.toString());
  } else if (typeof FormData !== 'undefined' && body instanceof FormData) {
    bytes = new TextEncoder().encode(serializeFormDataCanonical(body));
  } else if (body instanceof Uint8Array) {
    bytes = body;
  } else {
    bytes = new Uint8Array(body as ArrayBuffer);
  }
  if (bytes.byteLength === 0) return undefined;
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

/**
 * Reads a fetch request body for hashing without consuming it.
 */
async function readFetchBody(
  input: string | URL | Request,
  init: RequestInit | undefined
): Promise<ReplayRequestBody | undefined> {
  const body = init?.body;
  if (body == null) {
    if (typeof input !== 'string' && !(input instanceof URL) && input.body) {
      return new Uint8Array(await input.clone().arrayBuffer());
    }
    return undefined;
  }
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (typeof FormData !== 'undefined' && body instanceof FormData) return body;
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

function makeMatchKeySuffix(
  matchHeaders?: Record<string, string>,
  graphqlOperation?: string
): string {
  const parts: string[] = [];
  if (graphqlOperation) {
    parts.push(`gql:${graphqlOperation}`);
  }
  if (matchHeaders && Object.keys(matchHeaders).length > 0) {
    const normalized = normalizeHeaderMap(matchHeaders);
    const sorted = Object.keys(normalized)
      .sort(compareCodePoints)
      .map((k) => `${k}=${normalized[k]}`)
      .join('&');
    parts.push(`hdr:${sorted}`);
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

function headersMatchSubset(
  required: Record<string, string> | undefined,
  actual: Record<string, string> | undefined
): boolean {
  if (!required || Object.keys(required).length === 0) return true;
  if (!actual) return false;
  for (const [k, v] of Object.entries(required)) {
    if (actual[k.toLowerCase()] !== v) return false;
  }
  return true;
}

function matchesFaultRule(
  rule: NetworkFaultRule,
  method: string,
  normalizedUrl: string
): boolean {
  if (rule.method && normalizeMethod(rule.method) !== normalizeMethod(method)) {
    return false;
  }
  if (rule.urlPattern instanceof RegExp) {
    return rule.urlPattern.test(normalizedUrl);
  }
  return normalizedUrl.includes(rule.urlPattern) || normalizeReplayUrl(rule.urlPattern) === normalizedUrl;
}

interface InternalFaultState {
  rule: NetworkFaultRule;
  remaining: number | null;
}

function sleepReplayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class NetworkReplayTape {
  private readonly entries = new Map<string, NetworkReplayEntry>();
  /** `method url` -> keys of every entry recorded for that request line. */
  private readonly keysByRequestLine = new Map<string, Set<string>>();
  private readonly webSockets = new Map<string, WebSocketReplayEntry>();
  private readonly faults: InternalFaultState[] = [];
  private hits = 0;
  private misses = 0;

  constructor(
    initialEntries: NetworkReplayEntry[] = [],
    initialWebSockets: WebSocketReplayEntry[] = []
  ) {
    for (const entry of initialEntries) {
      this.store(
        entry.method,
        entry.url,
        entry.requestBodyHash,
        entry.response,
        entry.matchHeaders || entry.graphqlOperation
          ? { matchHeaders: entry.matchHeaders, graphqlOperation: entry.graphqlOperation }
          : undefined
      );
    }
    for (const ws of initialWebSockets) {
      this.recordWebSocket(ws);
    }
  }

  static makeKey(
    method: string,
    url: string,
    requestBodyHash?: string,
    matchOptions?: NetworkReplayMatchOptions
  ): string {
    const requestLine = `${normalizeMethod(method)} ${normalizeReplayUrl(url)}`;
    const bodyPart = requestBodyHash ? ` body:${requestBodyHash}` : '';
    const matchPart = makeMatchKeySuffix(
      matchOptions?.matchHeaders,
      matchOptions?.graphqlOperation
    );
    return `${requestLine}${bodyPart}${matchPart}`;
  }

  /**
   * Records (or overwrites) a deterministic HTTP response for
   * `(method, normalizedUrl, requestBody, matchOptions)`. Omit `requestBody` for body-less
   * requests; such an entry answers any body for its `(method, url)`.
   */
  record(
    method: string,
    url: string,
    response: RecordResponseInput,
    requestBody?: ReplayRequestBody | null,
    matchOptions?: NetworkReplayMatchOptions
  ): void {
    this.store(
      method,
      url,
      hashReplayRequestBody(method, requestBody),
      response,
      matchOptions
    );
  }

  private store(
    method: string,
    url: string,
    requestBodyHash: string | undefined,
    response: RecordResponseInput,
    matchOptions?: NetworkReplayMatchOptions
  ): void {
    const normalizedMethod = normalizeMethod(method);
    const normalizedUrl = normalizeReplayUrl(url);
    const normalizedMatchHeaders =
      matchOptions?.matchHeaders && Object.keys(matchOptions.matchHeaders).length > 0
        ? normalizeHeaderMap(matchOptions.matchHeaders)
        : undefined;
    const graphqlOperation = matchOptions?.graphqlOperation?.trim() || undefined;
    const normalizedMatchOpts: NetworkReplayMatchOptions | undefined =
      normalizedMatchHeaders || graphqlOperation
        ? {
            ...(normalizedMatchHeaders ? { matchHeaders: normalizedMatchHeaders } : {}),
            ...(graphqlOperation ? { graphqlOperation } : {}),
          }
        : undefined;

    const key = NetworkReplayTape.makeKey(
      normalizedMethod,
      normalizedUrl,
      requestBodyHash,
      normalizedMatchOpts
    );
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
      ...(normalizedMatchHeaders ? { matchHeaders: normalizedMatchHeaders } : {}),
      ...(graphqlOperation ? { graphqlOperation } : {}),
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
   * Registers a fault or artificial latency rule injected during `fetch` / `XMLHttpRequest` replay.
   */
  addFault(rule: NetworkFaultRule): void {
    this.faults.push({
      rule: { ...rule },
      remaining:
        typeof rule.times === 'number' && Number.isFinite(rule.times) && rule.times > 0
          ? Math.floor(rule.times)
          : null,
    });
  }

  clearFaults(): void {
    this.faults.length = 0;
  }

  getFaults(): NetworkFaultRule[] {
    return this.faults
      .filter((f) => f.remaining === null || f.remaining > 0)
      .map((f) => ({ ...f.rule }));
  }

  private consumeMatchingFault(method: string, normalizedUrl: string): NetworkFaultRule | null {
    for (const item of this.faults) {
      if (item.remaining !== null && item.remaining <= 0) continue;
      if (matchesFaultRule(item.rule, method, normalizedUrl)) {
        if (item.remaining !== null) item.remaining -= 1;
        return item.rule;
      }
    }
    return null;
  }

  /**
   * Records a deterministic WebSocket mock tape entry for `entry.url`.
   */
  recordWebSocket(entry: WebSocketReplayEntry): void {
    const normalizedUrl = normalizeReplayUrl(entry.url);
    this.webSockets.set(normalizedUrl, {
      url: normalizedUrl,
      ...(entry.protocols ? { protocols: [...entry.protocols] } : {}),
      frames: entry.frames.map((f) => ({ ...f })),
      ...(entry.closeCode !== undefined ? { closeCode: entry.closeCode } : {}),
      ...(entry.closeReason !== undefined ? { closeReason: entry.closeReason } : {}),
    });
  }

  getWebSocketEntry(url: string): WebSocketReplayEntry | undefined {
    const entry = this.webSockets.get(normalizeReplayUrl(url));
    if (!entry) return undefined;
    return {
      ...entry,
      ...(entry.protocols ? { protocols: [...entry.protocols] } : {}),
      frames: entry.frames.map((f) => ({ ...f })),
    };
  }

  /**
   * Resolution order:
   * 1. Entries with `matchHeaders` / `graphqlOperation` + exact body match
   * 2. Entries with `matchHeaders` / `graphqlOperation` (body-independent)
   * 3. Exact body match (no extra matchers)
   * 4. Body-less entry for `(method, url)` (legacy compatible)
   * 5. Single entry recorded for `(method, url)` when caller supplied no body
   */
  private lookup(
    method: string,
    url: string,
    requestBody: ReplayRequestBody | null | undefined,
    requestHeaders?: Record<string, string>
  ): NetworkReplayEntry | undefined {
    const requestBodyHash = hashReplayRequestBody(method, requestBody);
    const requestLine = NetworkReplayTape.makeKey(method, url);
    const normalizedHeaders = requestHeaders ? normalizeHeaderMap(requestHeaders) : undefined;
    const incomingGqlOp = extractGraphqlOperationName(requestBody);

    const candidateKeys = this.keysByRequestLine.get(requestLine);
    if (candidateKeys && candidateKeys.size > 0) {
      // Score specialized entries (those specifying matchHeaders or graphqlOperation)
      let bestSpecialized: { entry: NetworkReplayEntry; score: number } | null = null;
      for (const k of candidateKeys) {
        const candidate = this.entries.get(k);
        if (!candidate) continue;
        const hasSpecialized = Boolean(candidate.matchHeaders || candidate.graphqlOperation);
        if (!hasSpecialized) continue;

        if (candidate.graphqlOperation && candidate.graphqlOperation !== incomingGqlOp) {
          continue;
        }
        if (!headersMatchSubset(candidate.matchHeaders, normalizedHeaders)) {
          continue;
        }
        if (
          candidate.requestBodyHash !== undefined &&
          requestBodyHash !== undefined &&
          candidate.requestBodyHash !== requestBodyHash
        ) {
          continue;
        }
        if (candidate.requestBodyHash !== undefined && requestBodyHash === undefined) {
          continue;
        }
        let score = 0;
        if (candidate.requestBodyHash !== undefined) score += 4;
        if (candidate.graphqlOperation) score += 2;
        if (candidate.matchHeaders) score += Object.keys(candidate.matchHeaders).length;
        if (!bestSpecialized || score > bestSpecialized.score) {
          bestSpecialized = { entry: candidate, score };
        }
      }
      if (bestSpecialized) return bestSpecialized.entry;
    }

    if (requestBodyHash !== undefined) {
      const exact = this.entries.get(`${requestLine} body:${requestBodyHash}`);
      if (exact) return exact;
    }
    const bodyless = this.entries.get(requestLine);
    if (bodyless) return bodyless;
    if (requestBodyHash === undefined && candidateKeys?.size === 1) {
      const single = this.entries.get(candidateKeys.values().next().value!);
      if (
        single &&
        !single.graphqlOperation &&
        headersMatchSubset(single.matchHeaders, normalizedHeaders)
      ) {
        return single;
      }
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
      matchHeaders?: Record<string, string>;
      graphqlOperation?: string;
    } = {}
  ): void {
    this.record(
      method,
      url,
      {
        status: options.status ?? 200,
        ...(options.statusText !== undefined ? { statusText: options.statusText } : {}),
        headers: {
          'content-type': 'application/json',
          ...(options.headers ?? {}),
        },
        body: JSON.stringify(jsonBody),
        ...(options.recordedAt !== undefined ? { recordedAt: options.recordedAt } : {}),
      },
      options.requestBody,
      options.matchHeaders || options.graphqlOperation
        ? {
            matchHeaders: options.matchHeaders,
            graphqlOperation: options.graphqlOperation,
          }
        : undefined
    );
  }

  /**
   * Checks whether a response is recorded for `(method, url, requestBody, requestHeaders)` without modifying hit/miss stats.
   */
  has(
    method: string,
    url: string,
    requestBody?: ReplayRequestBody | null,
    requestHeaders?: Record<string, string>
  ): boolean {
    return this.lookup(method, url, requestBody, requestHeaders) !== undefined;
  }

  /**
   * Replays the recorded response for `(method, url, requestBody, requestHeaders)`, updating hit/miss counters.
   * Returns `null` on cache miss.
   */
  replay(
    method: string,
    url: string,
    requestBody?: ReplayRequestBody | null,
    requestHeaders?: Record<string, string>
  ): RecordedResponse | null {
    const entry = this.lookup(method, url, requestBody, requestHeaders);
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
    requestBody?: ReplayRequestBody | null,
    requestHeaders?: Record<string, string>
  ): RecordedResponse {
    const res = this.replay(method, url, requestBody, requestHeaders);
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
      const normalizedUrl = normalizeReplayUrl(url);

      // Fault / latency injection check
      const fault = this.consumeMatchingFault(method, normalizedUrl);
      if (fault) {
        if (typeof fault.delayMs === 'number' && fault.delayMs > 0) {
          await sleepReplayMs(fault.delayMs);
        }
        if (fault.networkError) {
          throw new TypeError(
            typeof fault.networkError === 'string'
              ? fault.networkError
              : `Network error injected for ${normalizeMethod(method)} ${normalizedUrl}`
          );
        }
        if (typeof fault.status === 'number') {
          return new Response(fault.body ?? '', {
            status: fault.status,
            statusText: fault.statusText ?? 'Injected Fault',
            headers: fault.headers ?? {},
          });
        }
      }

      const requestBody = await readFetchBody(input, init);
      const requestHeaders = extractRequestHeaders(input, init);
      const replayed = this.replay(method, url, requestBody, requestHeaders);
      if (replayed) {
        const body =
          replayed.bodyEncoding === 'base64'
            ? Buffer.from(replayed.body, 'base64')
            : replayed.body;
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
          this.record(
            method,
            url,
            {
              status: liveRes.status,
              statusText: liveRes.statusText,
              headers: headersObj,
              body,
              ...(binary ? { bodyEncoding: 'base64' as const } : {}),
            },
            requestBody
          );
        }
        return liveRes;
      }

      if (strict) {
        throw new NetworkReplayMissError(normalizeMethod(method), url, normalizedUrl);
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

  /**
   * Installs an `XMLHttpRequest` mock interceptor on `globalThis.XMLHttpRequest`
   * backed by this tape's `createFetch(options)` (inheriting URL normalization,
   * FormData/body hashing, header/GraphQL matching, and fault injection).
   */
  installGlobalXHR(options: ReplayFetchOptions = {}): () => void {
    const g = globalThis as Record<string, unknown>;
    const hadXhr = Object.prototype.hasOwnProperty.call(g, 'XMLHttpRequest');
    const previousXhr = g.XMLHttpRequest;
    const tapeFetch = this.createFetch(options);

    class ReplayXMLHttpRequest {
      static readonly UNSENT = 0;
      static readonly OPENED = 1;
      static readonly HEADERS_RECEIVED = 2;
      static readonly LOADING = 3;
      static readonly DONE = 4;

      readonly UNSENT = 0;
      readonly OPENED = 1;
      readonly HEADERS_RECEIVED = 2;
      readonly LOADING = 3;
      readonly DONE = 4;

      readyState = 0;
      status = 0;
      statusText = '';
      responseText = '';
      response: unknown = '';
      responseType: '' | 'text' | 'json' | 'arraybuffer' = '';
      responseURL = '';
      timeout = 0;
      withCredentials = false;
      upload = {
        addEventListener() {},
        removeEventListener() {},
      };

      onreadystatechange: ((ev?: unknown) => void) | null = null;
      onload: ((ev?: unknown) => void) | null = null;
      onerror: ((ev?: unknown) => void) | null = null;
      onloadend: ((ev?: unknown) => void) | null = null;
      onabort: ((ev?: unknown) => void) | null = null;

      private method = 'GET';
      private url = '';
      private requestHeaders: Record<string, string> = {};
      private responseHeaders: Record<string, string> = {};
      private listeners = new Map<string, Set<(ev?: unknown) => void>>();
      private aborted = false;

      open(method: string, url: string): void {
        this.method = method;
        this.url = url;
        this.aborted = false;
        this.readyState = 1;
        this.emit('readystatechange');
      }

      setRequestHeader(name: string, value: string): void {
        this.requestHeaders[name.toLowerCase()] = value;
      }

      getResponseHeader(name: string): string | null {
        return this.responseHeaders[name.toLowerCase()] ?? null;
      }

      getAllResponseHeaders(): string {
        return Object.entries(this.responseHeaders)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\r\n');
      }

      addEventListener(type: string, listener: (ev?: unknown) => void): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(listener);
      }

      removeEventListener(type: string, listener: (ev?: unknown) => void): void {
        this.listeners.get(type)?.delete(listener);
      }

      abort(): void {
        this.aborted = true;
        this.readyState = 4;
        this.emit('abort');
        this.emit('loadend');
      }

      send(body?: BodyInit | null): void {
        const init: RequestInit = {
          method: this.method,
          headers: this.requestHeaders,
          ...(body !== undefined && body !== null ? { body } : {}),
        };
        void tapeFetch(this.url, init).then(
          async (res) => {
            if (this.aborted) return;
            this.status = res.status;
            this.statusText = res.statusText;
            this.responseURL = normalizeReplayUrl(this.url);
            const hdrs: Record<string, string> = {};
            res.headers.forEach((v, k) => {
              hdrs[k.toLowerCase()] = v;
            });
            this.responseHeaders = hdrs;
            this.readyState = 2;
            this.emit('readystatechange');

            this.readyState = 3;
            this.emit('readystatechange');

            if (this.responseType === 'arraybuffer') {
              this.response = await res.arrayBuffer();
              this.responseText = '';
            } else {
              const text = await res.text();
              this.responseText = text;
              if (this.responseType === 'json') {
                try {
                  this.response = JSON.parse(text);
                } catch {
                  this.response = null;
                }
              } else {
                this.response = text;
              }
            }

            this.readyState = 4;
            this.emit('readystatechange');
            this.emit('load');
            this.emit('loadend');
          },
          (err) => {
            if (this.aborted) return;
            this.status = 0;
            this.readyState = 4;
            this.emit('readystatechange');
            this.emit('error', err);
            this.emit('loadend');
          }
        );
      }

      private emit(type: string, detail?: unknown): void {
        const ev = { type, target: this, currentTarget: this, error: detail };
        const propHandler = (this as unknown as Record<string, unknown>)[`on${type}`];
        if (typeof propHandler === 'function') {
          (propHandler as (e: unknown) => void)(ev);
        }
        for (const fn of Array.from(this.listeners.get(type) ?? [])) {
          fn(ev);
        }
      }
    }

    g.XMLHttpRequest = ReplayXMLHttpRequest;
    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      if (g.XMLHttpRequest === ReplayXMLHttpRequest) {
        if (hadXhr) g.XMLHttpRequest = previousXhr;
        else delete g.XMLHttpRequest;
      }
    };
  }

  /**
   * Installs a mock `WebSocket` interceptor on `globalThis.WebSocket` that replays
   * recorded `WebSocketReplayEntry` server frames and request/response triggers.
   */
  installGlobalWebSocket(options: { strict?: boolean } = {}): () => void {
    const g = globalThis as Record<string, unknown>;
    const hadWs = Object.prototype.hasOwnProperty.call(g, 'WebSocket');
    const previousWs = g.WebSocket;
    const tape = this;
    const strict = options.strict ?? true;

    class ReplayWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSING = 2;
      readonly CLOSED = 3;

      readonly url: string;
      readonly protocol: string;
      readyState = 0;
      readonly sentMessages: string[] = [];

      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;

      private listeners = new Map<string, Set<(ev: any) => void>>();
      private entry: WebSocketReplayEntry | undefined;
      private timers = new Set<ReturnType<typeof setTimeout>>();

      constructor(url: string | URL, protocols?: string | string[]) {
        const rawUrl = typeof url === 'string' ? url : url.toString();
        this.url = normalizeReplayUrl(rawUrl);
        this.protocol = Array.isArray(protocols) ? (protocols[0] ?? '') : (protocols ?? '');
        this.entry = tape.getWebSocketEntry(this.url);

        if (!this.entry) {
          tape.misses += 1;
          if (strict) {
            throw new NetworkReplayMissError('WS', rawUrl, this.url);
          }
          queueMicrotask(() => {
            this.readyState = 3;
            this.emit('error', { type: 'error', message: `Unrecorded WebSocket ${this.url}` });
            this.emit('close', { type: 'close', code: 1006, reason: 'Not Recorded' });
          });
          return;
        }

        tape.hits += 1;
        const matchedEntry = this.entry;
        queueMicrotask(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          for (const frame of matchedEntry.frames) {
            if (frame.direction !== 'server' || frame.onClientMessage !== undefined) continue;
            this.scheduleServerFrame(frame);
          }
          this.emit('open', { type: 'open' });
        });
      }

      private scheduleServerFrame(frame: WebSocketTapeFrame): void {
        const deliver = () => {
          if (this.readyState !== 1) return;
          this.emit('message', { type: 'message', data: frame.data });
        };
        if (typeof frame.delayMs === 'number' && frame.delayMs > 0) {
          const timer = setTimeout(() => {
            this.timers.delete(timer);
            deliver();
          }, frame.delayMs);
          this.timers.add(timer);
        } else {
          queueMicrotask(deliver);
        }
      }

      send(data: string | ArrayBuffer | ArrayBufferView): void {
        if (this.readyState !== 1) {
          throw new Error('ReplayWebSocket: cannot send while socket is not OPEN');
        }
        const text =
          typeof data === 'string'
            ? data
            : data instanceof ArrayBuffer
              ? new TextDecoder().decode(new Uint8Array(data))
              : new TextDecoder().decode(
                  new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                );
        this.sentMessages.push(text);
        if (!this.entry) return;
        for (const frame of this.entry.frames) {
          if (frame.direction !== 'server' || frame.onClientMessage === undefined) continue;
          const pattern = frame.onClientMessage;
          let matched = text === pattern;
          if (!matched) {
            try {
              matched = new RegExp(pattern).test(text);
            } catch {
              matched = false;
            }
          }
          if (matched) {
            this.scheduleServerFrame(frame);
          }
        }
      }

      close(code?: number, reason?: string): void {
        if (this.readyState === 3) return;
        for (const t of this.timers) clearTimeout(t);
        this.timers.clear();
        this.readyState = 3;
        this.emit('close', {
          type: 'close',
          code: code ?? this.entry?.closeCode ?? 1000,
          reason: reason ?? this.entry?.closeReason ?? '',
        });
      }

      addEventListener(type: string, listener: (ev: any) => void): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(listener);
      }

      removeEventListener(type: string, listener: (ev: any) => void): void {
        this.listeners.get(type)?.delete(listener);
      }

      private emit(type: string, ev: any): void {
        const propHandler = (this as unknown as Record<string, unknown>)[`on${type}`];
        if (typeof propHandler === 'function') {
          (propHandler as (e: unknown) => void)(ev);
        }
        for (const fn of Array.from(this.listeners.get(type) ?? [])) {
          fn(ev);
        }
      }
    }

    g.WebSocket = ReplayWebSocket;
    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      if (g.WebSocket === ReplayWebSocket) {
        if (hadWs) g.WebSocket = previousWs;
        else delete g.WebSocket;
      }
    };
  }

  /**
   * Installs `fetch`, `XMLHttpRequest`, and `WebSocket` interceptors together and
   * returns a single restore handle that cleanly reinstates all three.
   */
  installGlobalNetwork(options: ReplayFetchOptions = {}): () => void {
    const restoreFetch = this.installGlobalFetch(options);
    const restoreXhr = this.installGlobalXHR(options);
    const restoreWs = this.installGlobalWebSocket({ strict: options.strict });
    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      restoreWs();
      restoreXhr();
      restoreFetch();
    };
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
    this.webSockets.clear();
    this.faults.length = 0;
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
        ...(entry.matchHeaders ? { matchHeaders: { ...entry.matchHeaders } } : {}),
        ...(entry.graphqlOperation ? { graphqlOperation: entry.graphqlOperation } : {}),
        response: cloneResponse(entry.response),
      };
    });
    const sortedWsUrls = Array.from(this.webSockets.keys()).sort(compareCodePoints);
    const webSockets = sortedWsUrls.map((url) => {
      const ws = this.webSockets.get(url)!;
      return {
        url: ws.url,
        ...(ws.protocols ? { protocols: [...ws.protocols] } : {}),
        frames: ws.frames.map((f) => ({ ...f })),
        ...(ws.closeCode !== undefined ? { closeCode: ws.closeCode } : {}),
        ...(ws.closeReason !== undefined ? { closeReason: ws.closeReason } : {}),
      };
    });
    return {
      version: 1,
      entries,
      ...(webSockets.length > 0 ? { webSockets } : {}),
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
    return new NetworkReplayTape(
      data.entries,
      Array.isArray(data.webSockets) ? data.webSockets : []
    );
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
