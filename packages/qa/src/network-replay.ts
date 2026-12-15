/**
 * OpenPeach QA — Deterministic Network Replay Tape (Peach Section 06)
 *
 * Records and deterministically replays HTTP responses keyed by `(method, url)`,
 * tracks cache hits/misses, provides a drop-in `fetch` wrapper, and serializes
 * cleanly to deterministic JSON fixtures for CI pipelines.
 */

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
  /** When true (default if no `fallbackFetch`), throws on cache miss. */
  strict?: boolean;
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
    return `${normalizeMethod(method)} ${url}`;
  }

  /**
   * Records (or overwrites) a deterministic HTTP response for `(method, url)`.
   */
  record(method: string, url: string, response: RecordResponseInput): void {
    const normalizedMethod = normalizeMethod(method);
    const key = NetworkReplayTape.makeKey(normalizedMethod, url);
    const normalizedResponse: RecordedResponse = cloneResponse({
      status: response.status,
      ...(response.statusText !== undefined ? { statusText: response.statusText } : {}),
      headers: { ...(response.headers ?? {}) },
      body: response.body,
      ...(response.recordedAt !== undefined ? { recordedAt: response.recordedAt } : {}),
    });

    this.entries.set(key, {
      method: normalizedMethod,
      url,
      response: normalizedResponse,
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
   * Replays the recorded response for `(method, url)` or throws on miss (strict CI mode).
   */
  replayOrThrow(method: string, url: string): RecordedResponse {
    const res = this.replay(method, url);
    if (!res) {
      throw new Error(
        `NetworkReplayTape miss: no recorded response for ${NetworkReplayTape.makeKey(method, url)}`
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
        throw new Error(
          `NetworkReplayTape miss: unrecorded request ${NetworkReplayTape.makeKey(method, url)}`
        );
      }

      return new Response('', { status: 404, statusText: 'Not Recorded' });
    }) as typeof fetch;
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
}
