/**
 * OpenPeach QA — Deterministic Network Replay Tape (Peach Section 06)
 *
 * Records and deterministically replays HTTP responses keyed by `(method, normalizedUrl)`,
 * tracks cache hits/misses, provides a drop-in `fetch` wrapper and global `fetch`
 * interceptor (zero live network calls during benchmark runs), and serializes cleanly
 * to deterministic JSON fixtures for CI pipelines.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface RecordedResponse {
  status: number;
  statusText?: string;
  headers: Record<string, string>;
  body: string;
  recordedAt?: string;
}

export interface RecordResponseInput {
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  body: string;
  recordedAt?: string;
}

export interface NetworkReplayEntry {
  method: string;
  url: string;
  response: RecordedResponse;
}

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
    ...(res.recordedAt !== undefined ? { recordedAt: res.recordedAt } : {}),
  };
}

function normalizeMethod(method: string): string {
  return method.trim().toUpperCase();
}

/**
 * Normalizes a request URL for deterministic replay matching:
 * - Lowercases scheme and hostname for absolute URLs
 * - Strips default ports (`:80` for http, `:443` for https)
 * - Strips hash fragments (`#...`)
 * - Sorts query string parameters lexicographically by `(key, value)`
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
      const keyCmp = a[0].localeCompare(b[0]);
      return keyCmp !== 0 ? keyCmp : a[1].localeCompare(b[1]);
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
    const pathname =
      parsed.pathname === '/' && !trimmed.replace(/\?.*$/, '').endsWith('/')
        ? ''
        : parsed.pathname;

    return `${protocol}//${host}${portPart}${pathname}${sortedSearch}`;
  } catch {
    return trimmed;
  }
}

export class NetworkReplayTape {
  private readonly entries = new Map<string, NetworkReplayEntry>();
  private hits = 0;
  private misses = 0;

  constructor(initialEntries: NetworkReplayEntry[] = []) {
    for (const entry of initialEntries) {
      this.record(entry.method, entry.url, entry.response);
    }
  }

  static makeKey(method: string, url: string): string {
    return `${normalizeMethod(method)} ${normalizeReplayUrl(url)}`;
  }

  /**
   * Records (or overwrites) a deterministic HTTP response for `(method, normalizedUrl)`.
   */
  record(method: string, url: string, response: RecordResponseInput): void {
    const normalizedMethod = normalizeMethod(method);
    const normalizedUrl = normalizeReplayUrl(url);
    const key = NetworkReplayTape.makeKey(normalizedMethod, normalizedUrl);
    const normalizedResponse: RecordedResponse = cloneResponse({
      status: response.status,
      ...(response.statusText !== undefined ? { statusText: response.statusText } : {}),
      headers: { ...(response.headers ?? {}) },
      body: response.body,
      ...(response.recordedAt !== undefined ? { recordedAt: response.recordedAt } : {}),
    });

    this.entries.set(key, {
      method: normalizedMethod,
      url: normalizedUrl,
      response: normalizedResponse,
    });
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
    });
  }

  /**
   * Checks whether a response is recorded for `(method, url)` without modifying hit/miss stats.
   */
  has(method: string, url: string): boolean {
    return this.entries.has(NetworkReplayTape.makeKey(method, url));
  }

  /**
   * Replays the recorded response for `(method, url)`, updating hit/miss counters.
   * Returns `null` on cache miss.
   */
  replay(method: string, url: string): RecordedResponse | null {
    const key = NetworkReplayTape.makeKey(method, url);
    const entry = this.entries.get(key);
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
  replayOrThrow(method: string, url: string): RecordedResponse {
    const res = this.replay(method, url);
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

      const replayed = this.replay(method, url);
      if (replayed) {
        return new Response(replayed.body, {
          status: replayed.status,
          statusText: replayed.statusText,
          headers: replayed.headers,
        });
      }

      if (options.fallbackFetch) {
        const liveRes = await options.fallbackFetch(input, init);
        if (options.recordOnMiss) {
          const bodyText = await liveRes.clone().text();
          const headersObj: Record<string, string> = {};
          liveRes.headers.forEach((value, key) => {
            headersObj[key] = value;
          });
          this.record(method, url, {
            status: liveRes.status,
            statusText: liveRes.statusText,
            headers: headersObj,
            body: bodyText,
          });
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
   * and returns a restore function that reinstates the original `globalThis.fetch`.
   */
  installGlobalFetch(options: ReplayFetchOptions = {}): () => void {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = this.createFetch({
      strict: options.strict ?? !options.fallbackFetch,
      ...options,
    });
    let restored = false;
    return () => {
      if (!restored) {
        globalThis.fetch = originalFetch;
        restored = true;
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
    this.resetStats();
  }

  /**
   * Produces a plain object representation with deterministically sorted entries.
   */
  toObject(): SerializedNetworkReplayTape {
    const sortedKeys = Array.from(this.entries.keys()).sort();
    const entries = sortedKeys.map((key) => {
      const entry = this.entries.get(key)!;
      return {
        method: entry.method,
        url: entry.url,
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
