/**
 * @openpeach/web — Hybrid Localhost Bridge Daemon Client
 *
 * 100% browser-safe (zero Node.js dependencies). Auto-detects:
 *   1. Direct Local Daemon Mode: `window.__OPENPEACH_DAEMON__` injected when
 *      served directly from `http://127.0.0.1:<port>`.
 *   2. Hosted Studio Bridge Mode: `?daemon=...&token=...` URL parameters
 *      (immediately stripped via `window.history.replaceState` + persisted in
 *      `sessionStorage`) or existing `sessionStorage` credentials.
 *   3. Offline / Static Preview Mode: graceful fallback when no daemon is
 *      configured or reachable.
 *
 * Security contract:
 *   - HTTP `/api/daemon/*` uses `Authorization: Bearer <token>` ONLY (never `?token=`).
 *   - WebSocket `/ws` uses `Sec-WebSocket-Protocol: openpeach-token.<token>`.
 *   - Raw pairing tokens are never exposed in public state snapshots or DOM text.
 */

import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
  type DaemonCapabilities,
  type DaemonErrorResponse,
  type DaemonHealthResponse,
  type DaemonNativeVerifyStartRequest,
  type DaemonNativeVerifyStartResponse,
  type DaemonProjectEntry,
  type DaemonProjectListResponse,
  type DaemonRegisterProjectRequest,
  type DaemonRemoteProfileListResponse,
  type DaemonRemoteProfileSummary,
  type DaemonRemoteProfileUpsertRequest,
  type DaemonRemoteTestRequest,
  type DaemonRemoteTestResponse,
  type NativeBackendProvider,
  type NativeExecutionMode,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from '../../cli/src/daemon/protocol.ts';

export {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
};

export type {
  DaemonCapabilities,
  DaemonErrorResponse,
  DaemonHealthResponse,
  DaemonNativeVerifyStartRequest,
  DaemonNativeVerifyStartResponse,
  DaemonProjectEntry,
  DaemonProjectListResponse,
  DaemonRegisterProjectRequest,
  DaemonRemoteProfileListResponse,
  DaemonRemoteProfileSummary,
  DaemonRemoteProfileUpsertRequest,
  DaemonRemoteTestRequest,
  DaemonRemoteTestResponse,
  NativeBackendProvider,
  NativeExecutionMode,
  NativeVerifyProgressEvent,
  NativeVerifyReport,
};

export const DAEMON_STORAGE_KEYS = {
  BASE_URL: 'openpeach.daemon.baseUrl',
  TOKEN: 'openpeach.daemon.token',
} as const;

export const DIRECT_WORKER_STORAGE_KEYS = {
  BASE_URL: 'openpeach.directWorker.baseUrl',
  TOKEN: 'openpeach.directWorker.token',
} as const;

export type DaemonMode = 'direct' | 'hosted' | 'offline';
export type DaemonConnectionStatus = 'connected' | 'connecting' | 'offline' | 'unauthorized';

export interface WindowDaemonBootstrap {
  baseUrl?: string;
  token?: string;
  port?: number;
  host?: string;
  activeProjectId?: string | null;
}

export interface DaemonPairingConfig {
  baseUrl: string;
  token: string;
  mode: 'direct' | 'hosted';
}

export interface DaemonClientState {
  mode: DaemonMode;
  status: DaemonConnectionStatus;
  baseUrl: string | null;
  hasToken: boolean;
  health: DaemonHealthResponse | null;
  projects: DaemonProjectEntry[];
  activeProjectId: string | null;
  error: string | null;
}

export interface DaemonBrowserEnv {
  location?: {
    origin: string;
    href: string;
    pathname: string;
    search: string;
    hash: string;
    protocol: string;
    hostname: string;
    port: string;
  };
  history?: {
    state?: unknown;
    replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
  };
  sessionStorage?: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem: (key: string) => void;
  };
  daemonBootstrap?: WindowDaemonBootstrap | null;
}

export type DaemonFetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface DaemonClientOptions {
  env?: DaemonBrowserEnv;
  fetchImpl?: DaemonFetchLike;
  webSocketCtor?: typeof WebSocket;
  createObjectURL?: (blob: Blob) => string;
}

export type DaemonClientListener = (state: DaemonClientState) => void;

export function normalizeDaemonBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported daemon protocol: ${parsed.protocol}`);
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]';
}

function getDefaultBrowserEnv(): DaemonBrowserEnv {
  if (typeof window === 'undefined') {
    return {};
  }
  const win = window as unknown as {
    location?: DaemonBrowserEnv['location'];
    history?: DaemonBrowserEnv['history'];
    sessionStorage?: DaemonBrowserEnv['sessionStorage'];
    __OPENPEACH_DAEMON__?: WindowDaemonBootstrap;
  };
  return {
    location: win.location,
    history: win.history,
    sessionStorage: safeGetSessionStorage(win),
    daemonBootstrap: win.__OPENPEACH_DAEMON__ ?? null,
  };
}

function safeGetSessionStorage(
  win: { sessionStorage?: DaemonBrowserEnv['sessionStorage'] }
): DaemonBrowserEnv['sessionStorage'] | undefined {
  try {
    return win.sessionStorage;
  } catch {
    return undefined;
  }
}

function safeStorageGet(storage: DaemonBrowserEnv['sessionStorage'], key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeStorageSet(storage: DaemonBrowserEnv['sessionStorage'], key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode security errors.
  }
}

function safeStorageRemove(storage: DaemonBrowserEnv['sessionStorage'], key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Auto-detects Direct Local Daemon mode vs Hosted Studio Bridge mode.
 * When `?token=` is present in the URL, immediately persists to `sessionStorage`
 * and strips `token` via `history.replaceState` so it never leaks in browser
 * history, referrer headers, or screenshots.
 */
export function detectDaemonConfig(env: DaemonBrowserEnv = getDefaultBrowserEnv()): DaemonPairingConfig | null {
  const loc = env.location;
  const bootstrap = env.daemonBootstrap;

  // 1. Direct Local Daemon Mode (injected by `openpeach daemon` at 127.0.0.1)
  if (bootstrap && typeof bootstrap.token === 'string' && bootstrap.token.trim().length > 0) {
    const token = bootstrap.token.trim();
    let baseUrl: string;
    if (bootstrap.baseUrl) {
      baseUrl = normalizeDaemonBaseUrl(bootstrap.baseUrl);
    } else if (loc && isLoopbackHostname(loc.hostname)) {
      baseUrl = normalizeDaemonBaseUrl(loc.origin);
    } else {
      const host = bootstrap.host || DEFAULT_DAEMON_HOST;
      const port = bootstrap.port || DEFAULT_DAEMON_PORT;
      baseUrl = normalizeDaemonBaseUrl(`http://${host}:${port}`);
    }
    return { baseUrl, token, mode: 'direct' };
  }

  // 2. Hosted Studio Bridge Mode via URL query params (?daemon=...&token=...)
  if (loc && typeof loc.search === 'string' && loc.search.length > 1) {
    const params = new URLSearchParams(loc.search);
    const rawToken = params.get('token')?.trim() ?? '';
    const rawDaemon = params.get('daemon')?.trim() ?? '';

    if (rawToken.length > 0) {
      let baseUrl: string;
      try {
        baseUrl = rawDaemon
          ? normalizeDaemonBaseUrl(rawDaemon)
          : `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
      } catch {
        baseUrl = `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
      }

      // Persist in sessionStorage for reloads in the same tab
      safeStorageSet(env.sessionStorage, DAEMON_STORAGE_KEYS.BASE_URL, baseUrl);
      safeStorageSet(env.sessionStorage, DAEMON_STORAGE_KEYS.TOKEN, rawToken);

      // Immediately strip `token` from the URL bar and history
      params.delete('token');
      const remainingSearch = params.toString();
      const cleanUrl = `${loc.pathname}${remainingSearch ? `?${remainingSearch}` : ''}${loc.hash || ''}`;
      try {
        env.history?.replaceState(env.history.state ?? null, '', cleanUrl);
      } catch {
        // Ignore history API restrictions in sandboxed iframes
      }

      const isSameLoopback =
        isLoopbackHostname(loc.hostname) &&
        normalizeDaemonBaseUrl(loc.origin) === baseUrl;
      return {
        baseUrl,
        token: rawToken,
        mode: isSameLoopback ? 'direct' : 'hosted',
      };
    }
  }

  // 3. Previously paired sessionStorage credentials
  const storedToken = safeStorageGet(env.sessionStorage, DAEMON_STORAGE_KEYS.TOKEN)?.trim() ?? '';
  const storedUrl = safeStorageGet(env.sessionStorage, DAEMON_STORAGE_KEYS.BASE_URL)?.trim() ?? '';
  if (storedToken.length > 0) {
    let baseUrl: string;
    try {
      baseUrl = storedUrl
        ? normalizeDaemonBaseUrl(storedUrl)
        : `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
    } catch {
      baseUrl = `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}`;
    }
    const isSameLoopback =
      Boolean(loc && isLoopbackHostname(loc.hostname)) &&
      normalizeDaemonBaseUrl(loc!.origin) === baseUrl;
    return {
      baseUrl,
      token: storedToken,
      mode: isSameLoopback ? 'direct' : 'hosted',
    };
  }

  return null;
}

/**
 * Incrementally parses an `application/x-ndjson` stream of `NativeVerifyProgressEvent`
 * lines, handling arbitrary chunk boundaries and returning the final `NativeVerifyReport`
 * if emitted on a `complete` event.
 */
export async function readNdjsonStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: NativeVerifyProgressEvent) => void,
  signal?: AbortSignal
): Promise<NativeVerifyReport | null> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalReport: NativeVerifyReport | null = null;

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throw new DOMException('Native verify stream aborted', 'AbortError');
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let parsed: NativeVerifyProgressEvent;
    try {
      parsed = JSON.parse(trimmed) as NativeVerifyProgressEvent;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      return;
    }
    if (parsed.type === 'complete' && parsed.report) {
      finalReport = parsed.report;
    }
    onEvent(parsed);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) {
        throw new DOMException('Native verify stream aborted', 'AbortError');
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
        newlineIdx = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      processLine(buffer);
    }
    return finalReport;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Ignore already-released reader locks
    }
  }
}

export class DaemonRequestError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'DaemonRequestError';
    this.status = status;
    this.code = code;
  }
}

export class DaemonClient {
  private readonly env: DaemonBrowserEnv;
  private readonly fetchImpl: DaemonFetchLike;
  private readonly webSocketCtor?: typeof WebSocket;
  private readonly createObjectURLImpl?: (blob: Blob) => string;

  private token: string | null = null;
  private sessionGeneration = 0;
  private state: DaemonClientState;
  private readonly listeners = new Set<DaemonClientListener>();

  constructor(options: DaemonClientOptions = {}) {
    this.env = options.env ?? getDefaultBrowserEnv();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.webSocketCtor = options.webSocketCtor ?? (typeof WebSocket !== 'undefined' ? WebSocket : undefined);
    this.createObjectURLImpl =
      options.createObjectURL ??
      (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL.bind(URL)
        : undefined);

    const detected = detectDaemonConfig(this.env);
    if (detected) {
      this.token = detected.token;
      this.state = {
        mode: detected.mode,
        status: 'offline',
        baseUrl: detected.baseUrl,
        hasToken: true,
        health: null,
        projects: [],
        activeProjectId: this.env.daemonBootstrap?.activeProjectId ?? null,
        error: null,
      };
    } else {
      this.state = {
        mode: 'offline',
        status: 'offline',
        baseUrl: null,
        hasToken: false,
        health: null,
        projects: [],
        activeProjectId: null,
        error: null,
      };
    }
  }

  getState(): DaemonClientState {
    return {
      ...this.state,
      health: this.state.health ? { ...this.state.health, capabilities: { ...this.state.health.capabilities } } : null,
      projects: this.state.projects.map((p) => ({ ...p })),
    };
  }

  subscribe(listener: DaemonClientListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private updateState(patch: Partial<DaemonClientState>): void {
    this.state = { ...this.state, ...patch };
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  configure(
    rawBaseUrl: string,
    rawToken: string,
    opts: { persist?: boolean; mode?: 'direct' | 'hosted' } = {}
  ): void {
    const baseUrl = normalizeDaemonBaseUrl(rawBaseUrl);
    const token = rawToken.trim();
    if (!token) {
      throw new Error('Daemon pairing token is required');
    }
    this.sessionGeneration += 1;
    this.token = token;
    if (opts.persist !== false) {
      safeStorageSet(this.env.sessionStorage, DAEMON_STORAGE_KEYS.BASE_URL, baseUrl);
      safeStorageSet(this.env.sessionStorage, DAEMON_STORAGE_KEYS.TOKEN, token);
    }
    const mode = opts.mode ?? this.resolveModeForBaseUrl(baseUrl);
    this.updateState({
      mode,
      baseUrl,
      hasToken: true,
      error: null,
    });
  }

  disconnect(opts: { clearStorage?: boolean } = {}): void {
    this.sessionGeneration += 1;
    this.token = null;
    if (opts.clearStorage !== false) {
      safeStorageRemove(this.env.sessionStorage, DAEMON_STORAGE_KEYS.BASE_URL);
      safeStorageRemove(this.env.sessionStorage, DAEMON_STORAGE_KEYS.TOKEN);
    }
    this.updateState({
      mode: 'offline',
      status: 'offline',
      baseUrl: null,
      hasToken: false,
      health: null,
      projects: [],
      activeProjectId: null,
      error: null,
    });
  }

  private resolveModeForBaseUrl(baseUrl: string): 'direct' | 'hosted' {
    const loc = this.env.location;
    if (loc && isLoopbackHostname(loc.hostname)) {
      try {
        if (normalizeDaemonBaseUrl(loc.origin) === baseUrl) {
          return 'direct';
        }
      } catch {
        // Ignore invalid origin
      }
    }
    return 'hosted';
  }

  private requireConfig(): { baseUrl: string; token: string } {
    if (!this.state.baseUrl || !this.token) {
      throw new DaemonRequestError('Local daemon is not paired', 0, 'NOT_CONFIGURED');
    }
    return { baseUrl: this.state.baseUrl, token: this.token };
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    const { token } = this.requireConfig();
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  private async requestJson<T>(
    path: string,
    init: { method?: string; body?: unknown; signal?: AbortSignal } = {}
  ): Promise<T> {
    const generation = this.sessionGeneration;
    const { baseUrl } = this.requireConfig();
    const headers = this.authHeaders(
      init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined
    );
    const resp = await this.fetchImpl(`${baseUrl}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });

    if (!resp.ok) {
      let errMsg = `Daemon request failed (${resp.status})`;
      let code: string | undefined;
      try {
        const errBody = (await resp.json()) as DaemonErrorResponse;
        if (errBody && typeof errBody.error === 'string' && errBody.error.trim().length > 0) {
          errMsg = errBody.error;
        }
        if (errBody && typeof errBody.code === 'string') {
          code = errBody.code;
        }
      } catch {
        // Ignore non-JSON error body
      }
      if ((resp.status === 401 || resp.status === 403) && generation === this.sessionGeneration) {
        this.updateState({ status: 'unauthorized', error: errMsg });
      }
      throw new DaemonRequestError(errMsg, resp.status, code);
    }

    if (resp.status === 204) {
      return undefined as T;
    }
    return (await resp.json()) as T;
  }

  private async probeHealth(
    path: string,
    signal?: AbortSignal
  ): Promise<DaemonHealthResponse | null> {
    if (!this.state.baseUrl || !this.token) {
      this.updateState({ status: 'offline', health: null, error: null });
      return null;
    }
    const generation = this.sessionGeneration;
    this.updateState({ status: 'connecting', error: null });
    try {
      const health = await this.requestJson<DaemonHealthResponse>(path, { signal });
      if (generation !== this.sessionGeneration) {
        return null;
      }
      this.updateState({
        status: 'connected',
        health,
        activeProjectId: health.activeProjectId ?? this.state.activeProjectId,
        error: null,
      });
      return health;
    } catch (err) {
      if (generation !== this.sessionGeneration) {
        return null;
      }
      if (err instanceof DaemonRequestError && (err.status === 401 || err.status === 403)) {
        this.updateState({
          status: 'unauthorized',
          health: null,
          error: err.message,
        });
        return null;
      }
      const message = err instanceof Error ? err.message : 'Local daemon unreachable';
      this.updateState({
        status: 'offline',
        health: null,
        error: message,
      });
      return null;
    }
  }

  /**
   * Probes `GET /api/daemon/health` using Bearer auth.
   * Gracefully updates state to `offline` or `unauthorized` on failure without throwing.
   */
  async checkHealth(signal?: AbortSignal): Promise<DaemonHealthResponse | null> {
    return this.probeHealth(DAEMON_ROUTES.HEALTH, signal);
  }

  /**
   * Forces a fresh capability probe via `GET /api/daemon/health?refresh=1`.
   * Gracefully updates state on failure without throwing.
   */
  async refreshHealth(signal?: AbortSignal): Promise<DaemonHealthResponse | null> {
    return this.probeHealth(`${DAEMON_ROUTES.HEALTH}?refresh=1`, signal);
  }

  async testRemoteWorker(
    req: DaemonRemoteTestRequest,
    signal?: AbortSignal
  ): Promise<DaemonRemoteTestResponse> {
    return this.requestJson<DaemonRemoteTestResponse>(DAEMON_ROUTES.REMOTE_TEST, {
      method: 'POST',
      body: req,
      signal,
    });
  }

  async listRemoteProfiles(signal?: AbortSignal): Promise<DaemonRemoteProfileListResponse> {
    return this.requestJson<DaemonRemoteProfileListResponse>(DAEMON_ROUTES.REMOTE_PROFILES, {
      signal,
    });
  }

  async saveRemoteProfile(
    req: DaemonRemoteProfileUpsertRequest,
    signal?: AbortSignal
  ): Promise<DaemonRemoteProfileSummary> {
    return this.requestJson<DaemonRemoteProfileSummary>(DAEMON_ROUTES.REMOTE_PROFILES, {
      method: 'POST',
      body: req,
      signal,
    });
  }

  async deleteRemoteProfile(id: string, signal?: AbortSignal): Promise<void> {
    await this.requestJson<void>(`${DAEMON_ROUTES.REMOTE_PROFILES}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      signal,
    });
  }

  /**
   * Connects to the configured daemon: verifies health and hydrates registered projects.
   * Returns `true` if connected, `false` if offline/unauthorized (never throws).
   */
  async connect(signal?: AbortSignal): Promise<boolean> {
    const generation = this.sessionGeneration;
    const health = await this.checkHealth(signal);
    if (!health || generation !== this.sessionGeneration) {
      return false;
    }
    try {
      await this.listProjects(signal);
    } catch {
      // Health succeeded; project list failure shouldn't break connectivity.
    }
    return generation === this.sessionGeneration;
  }

  async listProjects(signal?: AbortSignal): Promise<DaemonProjectListResponse> {
    const generation = this.sessionGeneration;
    const list = await this.requestJson<DaemonProjectListResponse>(DAEMON_ROUTES.PROJECTS, { signal });
    if (generation === this.sessionGeneration) {
      this.updateState({
        projects: Array.isArray(list.projects) ? list.projects : [],
        activeProjectId: list.activeProjectId ?? null,
      });
    }
    return list;
  }

  async registerProject(
    req: DaemonRegisterProjectRequest,
    signal?: AbortSignal
  ): Promise<DaemonProjectEntry> {
    const created = await this.requestJson<DaemonProjectEntry>(DAEMON_ROUTES.PROJECTS, {
      method: 'POST',
      body: req,
      signal,
    });
    try {
      await this.listProjects(signal);
    } catch {
      // Best-effort refresh
    }
    return created;
  }

  async deleteProject(projectId: string, signal?: AbortSignal): Promise<void> {
    await this.requestJson<void>(`${DAEMON_ROUTES.PROJECTS}/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
      signal,
    });
    try {
      await this.listProjects(signal);
    } catch {
      // Best-effort refresh
    }
  }

  async activateProject(
    projectId: string,
    signal?: AbortSignal
  ): Promise<{ activeProjectId: string; project?: DaemonProjectEntry }> {
    const generation = this.sessionGeneration;
    const res = await this.requestJson<{ activeProjectId?: string; project?: DaemonProjectEntry }>(
      `${DAEMON_ROUTES.PROJECTS}/${encodeURIComponent(projectId)}/activate`,
      {
        method: 'POST',
        signal,
      }
    );
    const activeProjectId = res?.activeProjectId ?? projectId;
    if (generation === this.sessionGeneration) {
      this.updateState({ activeProjectId });
    }
    return { activeProjectId, project: res?.project };
  }

  async startNativeVerify(
    req: DaemonNativeVerifyStartRequest,
    signal?: AbortSignal
  ): Promise<DaemonNativeVerifyStartResponse> {
    return this.requestJson<DaemonNativeVerifyStartResponse>(DAEMON_ROUTES.NATIVE_VERIFY, {
      method: 'POST',
      body: req,
      signal,
    });
  }

  async cancelNativeVerify(jobId: string, signal?: AbortSignal): Promise<void> {
    await this.requestJson<void>(`${DAEMON_ROUTES.NATIVE_VERIFY}/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
      signal,
    });
  }

  async streamNativeVerify(
    jobId: string,
    onEvent: (event: NativeVerifyProgressEvent) => void,
    signal?: AbortSignal
  ): Promise<NativeVerifyReport | null> {
    const { baseUrl } = this.requireConfig();
    const url = `${baseUrl}${DAEMON_ROUTES.NATIVE_VERIFY}/${encodeURIComponent(jobId)}/stream`;
    const resp = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.authHeaders({ Accept: 'application/x-ndjson' }),
      signal,
    });
    if (!resp.ok) {
      let errMsg = `Native verify stream failed (${resp.status})`;
      try {
        const body = (await resp.json()) as DaemonErrorResponse;
        if (body?.error) errMsg = body.error;
      } catch {
        // Ignore
      }
      throw new DaemonRequestError(errMsg, resp.status);
    }
    if (!resp.body) {
      return null;
    }
    return readNdjsonStream(resp.body, onEvent, signal);
  }

  getArtifactUrl(jobId: string, artifactName: string): string {
    const { baseUrl } = this.requireConfig();
    return `${baseUrl}${DAEMON_ROUTES.NATIVE_VERIFY}/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(artifactName)}`;
  }

  async fetchArtifactBlobUrl(
    jobId: string,
    artifactName: string,
    signal?: AbortSignal
  ): Promise<string> {
    const url = this.getArtifactUrl(jobId, artifactName);
    const resp = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.authHeaders(),
      signal,
    });
    if (!resp.ok) {
      throw new DaemonRequestError(`Failed to fetch artifact (${resp.status})`, resp.status);
    }
    const blob = await resp.blob();
    if (this.createObjectURLImpl) {
      return this.createObjectURLImpl(blob);
    }
    const buf = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < buf.length; i++) {
      binary += String.fromCharCode(buf[i]!);
    }
    const mime = blob.type || 'image/png';
    return `data:${mime};base64,${btoa(binary)}`;
  }

  /**
   * Builds WebSocket URL + `Sec-WebSocket-Protocol: openpeach-token.<token>`
   * subprotocol array for authenticated daemon WebSocket connections.
   */
  getWebSocketConnectionParams(wsPath: string = DAEMON_ROUTES.WS): {
    url: string;
    protocols: string[];
  } {
    const { baseUrl, token } = this.requireConfig();
    const parsed = new URL(baseUrl);
    const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
    return {
      url: `${wsProto}//${parsed.host}${normalizedPath}`,
      protocols: [`${WS_TOKEN_SUBPROTOCOL_PREFIX}${token}`],
    };
  }

  createWebSocket(wsPath: string = DAEMON_ROUTES.WS): WebSocket {
    if (!this.webSocketCtor) {
      throw new Error('WebSocket constructor is unavailable in this environment');
    }
    const { url, protocols } = this.getWebSocketConnectionParams(wsPath);
    return new this.webSocketCtor(url, protocols);
  }
}

export function createDaemonClient(options?: DaemonClientOptions): DaemonClient {
  return new DaemonClient(options);
}

// ---------------------------------------------------------------------------
// Direct BYO Worker Client (Inspection & Live Monitoring Without Local Daemon)
// ---------------------------------------------------------------------------

export interface DirectWorkerSessionConfig {
  baseUrl: string;
  token: string;
}

export interface DirectWorkerClientOptions {
  baseUrl?: string;
  token?: string;
  env?: DaemonBrowserEnv;
  fetchImpl?: DaemonFetchLike;
  restoreFromSession?: boolean;
}

export interface DirectWorkerClientState {
  baseUrl: string | null;
  hasToken: boolean;
}

export function sanitizeTokenFromText(text: string, token?: string | null): string {
  let out = text;
  const trimmedToken = token?.trim();
  if (trimmedToken && trimmedToken.length > 0) {
    out = out.split(trimmedToken).join('[REDACTED]');
  }
  // Redact any inline Bearer token patterns
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  return out;
}

export function normalizeDirectWorkerBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Remote worker URL is required');
  }
  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const withScheme = hasExplicitScheme ? trimmed : `http://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported worker protocol: ${parsed.protocol}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${cleanPath}`;
}

/**
 * Reads direct BYO worker credentials from `sessionStorage` (never `localStorage`).
 */
export function loadDirectWorkerSession(
  env: DaemonBrowserEnv = getDefaultBrowserEnv()
): DirectWorkerSessionConfig | null {
  const rawUrl = safeStorageGet(env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.BASE_URL)?.trim() ?? '';
  const token = safeStorageGet(env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.TOKEN)?.trim() ?? '';
  if (!rawUrl || !token) {
    return null;
  }
  try {
    return {
      baseUrl: normalizeDirectWorkerBaseUrl(rawUrl),
      token,
    };
  } catch {
    return null;
  }
}

/**
 * Persists direct BYO worker credentials strictly in `sessionStorage` (never `localStorage`).
 */
export function saveDirectWorkerSession(
  baseUrl: string,
  token: string,
  env: DaemonBrowserEnv = getDefaultBrowserEnv()
): DirectWorkerSessionConfig {
  const normalizedUrl = normalizeDirectWorkerBaseUrl(baseUrl);
  const trimmedToken = token.trim();
  if (!trimmedToken) {
    throw new Error('Worker Bearer token is required');
  }
  safeStorageSet(env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.BASE_URL, normalizedUrl);
  safeStorageSet(env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.TOKEN, trimmedToken);
  return { baseUrl: normalizedUrl, token: trimmedToken };
}

/**
 * Clears direct BYO worker credentials from `sessionStorage`.
 */
export function clearDirectWorkerSession(
  env: DaemonBrowserEnv = getDefaultBrowserEnv()
): void {
  safeStorageRemove(env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.BASE_URL);
  safeStorageRemove(env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.TOKEN);
}

/**
 * Browser-safe client talking directly to a user-provided BYO `openpeach worker`
 * for authenticated health inspection, job status polling, live NDJSON job
 * streaming, and artifact URL construction without requiring a local daemon.
 *
 * Security contract:
 *   - Uses `Authorization: Bearer <token>` against `/v1/health` and `/v1/jobs/*`.
 *   - Credentials are stored strictly in `sessionStorage` (NEVER `localStorage`).
 *   - Raw tokens are never exposed in public state snapshots or error messages.
 */
export class DirectWorkerClient {
  private readonly env: DaemonBrowserEnv;
  private readonly fetchImpl: DaemonFetchLike;
  private baseUrl: string | null = null;
  private token: string | null = null;

  constructor(options: DirectWorkerClientOptions = {}) {
    this.env = options.env ?? getDefaultBrowserEnv();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

    if (options.baseUrl !== undefined && options.baseUrl.trim().length > 0) {
      this.baseUrl = normalizeDirectWorkerBaseUrl(options.baseUrl);
    }
    if (options.token !== undefined && options.token.trim().length > 0) {
      this.token = options.token.trim();
    }

    if (options.restoreFromSession !== false && (!this.baseUrl || !this.token)) {
      const restored = loadDirectWorkerSession(this.env);
      if (restored) {
        if (!this.baseUrl) this.baseUrl = restored.baseUrl;
        if (!this.token) this.token = restored.token;
      }
    }
  }

  getState(): DirectWorkerClientState {
    return {
      baseUrl: this.baseUrl,
      hasToken: Boolean(this.token),
    };
  }

  configure(
    rawBaseUrl: string,
    rawToken: string,
    opts: { persist?: boolean } = {}
  ): DirectWorkerClientState {
    const normalizedUrl = normalizeDirectWorkerBaseUrl(rawBaseUrl);
    const trimmedToken = rawToken.trim();
    this.baseUrl = normalizedUrl;
    this.token = trimmedToken.length > 0 ? trimmedToken : null;
    if (opts.persist !== false) {
      if (this.token) {
        saveDirectWorkerSession(normalizedUrl, this.token, this.env);
      } else {
        safeStorageSet(this.env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.BASE_URL, normalizedUrl);
        safeStorageRemove(this.env.sessionStorage, DIRECT_WORKER_STORAGE_KEYS.TOKEN);
      }
    }
    return this.getState();
  }

  saveToSession(): void {
    if (!this.baseUrl || !this.token) {
      throw new Error('Direct worker URL and token must be configured before saving to session');
    }
    saveDirectWorkerSession(this.baseUrl, this.token, this.env);
  }

  clearSession(): void {
    this.baseUrl = null;
    this.token = null;
    clearDirectWorkerSession(this.env);
  }

  private requireConfig(): { baseUrl: string; token: string } {
    if (!this.baseUrl) {
      throw new DaemonRequestError('Remote worker URL is required', 0, 'NOT_CONFIGURED');
    }
    if (!this.token) {
      throw new DaemonRequestError('Remote worker Bearer token is required', 0, 'NOT_CONFIGURED');
    }
    return { baseUrl: this.baseUrl, token: this.token };
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    const { token } = this.requireConfig();
    return {
      Authorization: `Bearer ${token}`,
      ...extra,
    };
  }

  /**
   * Probes `GET <baseUrl>/v1/health` with `Authorization: Bearer <token>`
   * (never unauthenticated `/healthz`). Never throws or leaks the raw token.
   */
  async checkHealth(signal?: AbortSignal): Promise<DaemonRemoteTestResponse> {
    const baseUrl = this.baseUrl;
    const token = this.token;
    if (!baseUrl) {
      return {
        ok: false,
        latencyMs: 0,
        error: 'Remote worker URL is required.',
      };
    }
    if (!token) {
      return {
        ok: false,
        latencyMs: 0,
        error: 'Remote worker Bearer token is required.',
      };
    }

    const redactHealthError = (text: string): string => {
      let out = sanitizeTokenFromText(text, token);
      if (this.token && this.token !== token) {
        out = sanitizeTokenFromText(out, this.token);
      }
      return out;
    };

    const startedAt = Date.now();
    try {
      const resp = await this.fetchImpl(`${baseUrl}/v1/health`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        signal,
      });
      const latencyMs = Math.max(0, Date.now() - startedAt);

      if (!resp.ok) {
        let rawErr =
          resp.status === 401 || resp.status === 403
            ? `Authentication failed (${resp.status}): invalid worker token.`
            : `Worker health check failed (${resp.status}).`;
        try {
          const errBody = (await resp.json()) as { error?: unknown };
          if (errBody && typeof errBody.error === 'string' && errBody.error.trim().length > 0) {
            rawErr =
              resp.status === 401 || resp.status === 403
                ? `Authentication failed (${resp.status}): ${errBody.error.trim()}`
                : errBody.error.trim();
          }
        } catch {
          // Ignore non-JSON error body
        }
        return {
          ok: false,
          statusCode: resp.status,
          latencyMs,
          error: redactHealthError(rawErr),
        };
      }

      let data: Record<string, unknown> = {};
      try {
        data = (await resp.json()) as Record<string, unknown>;
      } catch {
        // Accept empty/minimal 200 OK
      }

      const protocolVersion =
        typeof data.protocolVersion === 'number'
          ? data.protocolVersion
          : typeof data.version === 'number'
            ? data.version
            : undefined;
      const platform = typeof data.platform === 'string' ? data.platform : undefined;

      return {
        ok: true,
        statusCode: resp.status,
        protocolVersion,
        platform,
        latencyMs,
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const rawMsg = err instanceof Error ? err.message : 'Remote worker unreachable';
      return {
        ok: false,
        latencyMs,
        error: redactHealthError(rawMsg),
      };
    }
  }

  /**
   * Fetches job status via `GET <baseUrl>/v1/jobs/:id` with Bearer auth.
   */
  async getJobStatus<T = Record<string, unknown>>(
    jobId: string,
    signal?: AbortSignal
  ): Promise<T> {
    const { baseUrl, token } = this.requireConfig();
    const url = `${baseUrl}/v1/jobs/${encodeURIComponent(jobId)}`;
    const resp = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.authHeaders({ Accept: 'application/json' }),
      signal,
    });
    if (!resp.ok) {
      let errMsg = `Worker job status failed (${resp.status})`;
      let code: string | undefined;
      try {
        const body = (await resp.json()) as DaemonErrorResponse;
        if (body?.error) errMsg = body.error;
        if (body?.code) code = body.code;
      } catch {
        // Ignore non-JSON error body
      }
      throw new DaemonRequestError(sanitizeTokenFromText(errMsg, token), resp.status, code);
    }
    return (await resp.json()) as T;
  }

  /**
   * Streams live NDJSON progress events via `GET <baseUrl>/v1/jobs/:id/stream`
   * with Bearer auth using `readNdjsonStream`.
   */
  async streamJob(
    jobId: string,
    onEvent: (event: NativeVerifyProgressEvent) => void,
    signal?: AbortSignal
  ): Promise<NativeVerifyReport | null> {
    const { baseUrl, token } = this.requireConfig();
    const url = `${baseUrl}/v1/jobs/${encodeURIComponent(jobId)}/stream`;
    const resp = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.authHeaders({ Accept: 'application/x-ndjson' }),
      signal,
    });
    if (!resp.ok) {
      let errMsg = `Worker job stream failed (${resp.status})`;
      try {
        const body = (await resp.json()) as DaemonErrorResponse;
        if (body?.error) errMsg = body.error;
      } catch {
        // Ignore non-JSON error body
      }
      throw new DaemonRequestError(sanitizeTokenFromText(errMsg, token), resp.status);
    }
    if (!resp.body) {
      return null;
    }
    return readNdjsonStream(resp.body, onEvent, signal);
  }

  /**
   * Returns `<baseUrl>/v1/jobs/:id/artifacts/:name` with cleanly encoded segments.
   */
  getArtifactUrl(jobId: string, name: string): string {
    if (!this.baseUrl) {
      throw new DaemonRequestError('Remote worker URL is required', 0, 'NOT_CONFIGURED');
    }
    return `${this.baseUrl}/v1/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(name)}`;
  }

  /**
   * Fetches an authenticated worker artifact and returns an object/data URL for previewing.
   */
  async fetchArtifactBlobUrl(
    jobId: string,
    name: string,
    signal?: AbortSignal
  ): Promise<string> {
    const { token } = this.requireConfig();
    const url = this.getArtifactUrl(jobId, name);
    const resp = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.authHeaders(),
      signal,
    });
    if (!resp.ok) {
      throw new DaemonRequestError(
        sanitizeTokenFromText(`Worker artifact fetch failed (${resp.status})`, token),
        resp.status
      );
    }
    const blob = await resp.blob();
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      return URL.createObjectURL(blob);
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const rawMime = blob.type || resp.headers.get('content-type') || 'application/octet-stream';
    const normalizedMime = (rawMime.split(';')[0]?.trim() || '').toLowerCase();
    const mime = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(normalizedMime)
      ? normalizedMime
      : 'application/octet-stream';
    let base64 = '';
    if (typeof Buffer !== 'undefined') {
      base64 = Buffer.from(bytes).toString('base64');
    } else if (typeof btoa === 'function') {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      base64 = btoa(bin);
    } else {
      throw new DaemonRequestError('Unable to materialize authenticated artifact URL in this environment', 0);
    }
    return `data:${mime};base64,${base64}`;
  }
}

export function createDirectWorkerClient(
  options?: DirectWorkerClientOptions
): DirectWorkerClient {
  return new DirectWorkerClient(options);
}
