/**
 * @openpeach/web — Zero-Backend Browser GitHub Actions `workflow_dispatch` Client
 *
 * Pure-browser GitHub REST API client (`https://api.github.com`) supporting:
 *   1. Fine-Grained PAT (`Actions: Read and write` + `Contents: Read`) persisted
 *      strictly in `sessionStorage` (`openpeach.gh.token`, `openpeach.gh.repo`)
 *      — NEVER `localStorage`.
 *   2. GitHub OAuth PKCE helpers (`generatePkcePair`, `buildPkceAuthUrl`,
 *      `exchangePkceCode`) when `window.__OPENPEACH_CONSOLE_CONFIG__` supplies
 *      `githubOAuthClientId` and a token exchange URL.
 *
 * Security invariants:
 *   - Tokens are stored ONLY in `sessionStorage` and NEVER leaked into errors,
 *     state snapshots, or DOM text.
 *   - All GitHub `html_url` links are validated to start with `https://github.com/`.
 *   - `mountGitHubDispatchPanel` renders ALL GitHub API strings strictly via
 *     `document.createElement` + `textContent` (NEVER `innerHTML`).
 */

export const GITHUB_API_BASE_URL = 'https://api.github.com';
export const GITHUB_OAUTH_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
export const DEFAULT_GITHUB_WORKFLOW_ID = 'openpeach.yml';

export const GITHUB_STORAGE_KEYS = {
  TOKEN: 'openpeach.gh.token',
  REPO: 'openpeach.gh.repo',
} as const;

export const GITHUB_SCOPE_HINT =
  'Ensure your Fine-Grained PAT has "Actions: Read and write" and "Contents: Read" permissions for this repository.';

export interface GitHubSessionStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export type GitHubFetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface GitHubOAuthConsoleConfig {
  githubOAuthClientId?: string;
  githubOAuthTokenExchangeUrl?: string;
  tokenExchangeUrl?: string;
}

export interface ResolvedGitHubOAuthConfig {
  clientId: string;
  tokenExchangeUrl: string;
}

export interface GitHubUserProfile {
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface GitHubWorkflowDispatchInputs {
  device?: string;
  backend?: string;
  publish_preview?: boolean | string;
  [key: string]: string | boolean | undefined;
}

export interface GitHubDispatchWorkflowParams {
  owner: string;
  repo: string;
  workflowId?: string;
  ref: string;
  inputs?: GitHubWorkflowDispatchInputs;
}

export interface GitHubDispatchWorkflowResult {
  ok: true;
  status: 204;
  owner: string;
  repo: string;
  workflowId: string;
  ref: string;
}

export interface GitHubWorkflowRunSummary {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  head_branch: string | null;
  head_sha: string | null;
  created_at: string | null;
  updated_at: string | null;
  artifactCount?: number;
}

export interface GitHubListRecentRunsParams {
  owner: string;
  repo: string;
  workflowId?: string;
  perPage?: number;
}

export interface GitHubPollRunStatusParams {
  owner: string;
  repo: string;
  runId: number | string;
  intervalMs?: number;
  maxAttempts?: number;
  signal?: AbortSignal;
  includeArtifacts?: boolean;
  onUpdate?: (run: GitHubWorkflowRunSummary) => void;
}

export interface GitHubPkcePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
}

export interface BuildPkceAuthUrlParams {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope?: string;
  authorizeBaseUrl?: string;
}

export interface ExchangePkceCodeParams {
  tokenExchangeUrl: string;
  clientId: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  fetchImpl?: GitHubFetchLike;
}

export interface ExchangePkceCodeResult {
  accessToken: string;
  tokenType: string;
  scope: string;
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly hint: string | null;

  constructor(message: string, status: number, hint: string | null = null) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.hint = hint;
  }
}

/**
 * Validates that a GitHub web URL strictly begins with `https://github.com/`.
 * Rejects non-HTTPS, lookalike hosts (`github.com.evil.com`), control chars,
 * `javascript:`, `data:`, and malformed URLs.
 */
export function validateGitHubHtmlUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (!trimmed.startsWith('https://github.com/')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.origin !== 'https://github.com') {
    return null;
  }

  return trimmed;
}

function validateTokenExchangeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('Invalid OAuth tokenExchangeUrl.');
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
      throw new Error('OAuth tokenExchangeUrl must not be protocol-relative.');
    }
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid OAuth tokenExchangeUrl.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Disallowed OAuth tokenExchangeUrl protocol "${parsed.protocol}".`);
  }
  return trimmed;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Generates an RFC 7636 PKCE verifier and S256 challenge using Web Crypto.
 */
export async function generatePkcePair(
  cryptoImpl: Crypto = globalThis.crypto,
): Promise<GitHubPkcePair> {
  const randomBytes = new Uint8Array(32);
  cryptoImpl.getRandomValues(randomBytes);
  const codeVerifier = bytesToBase64Url(randomBytes);

  const encoded = new TextEncoder().encode(codeVerifier);
  const digestBuffer = await cryptoImpl.subtle.digest('SHA-256', encoded);
  const codeChallenge = bytesToBase64Url(new Uint8Array(digestBuffer));

  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256',
  };
}

/**
 * Builds the GitHub OAuth PKCE authorization URL.
 */
export function buildPkceAuthUrl(params: BuildPkceAuthUrlParams): string {
  const baseUrl = params.authorizeBaseUrl ?? GITHUB_OAUTH_AUTHORIZE_URL;
  const safeBase = validateGitHubHtmlUrl(baseUrl);
  if (!safeBase) {
    throw new Error('GitHub OAuth authorize URL must start with https://github.com/.');
  }

  const clientId = params.clientId.trim();
  const redirectUri = params.redirectUri.trim();
  const state = params.state.trim();
  const codeChallenge = params.codeChallenge.trim();

  if (!clientId || !redirectUri || !state || !codeChallenge) {
    throw new Error(
      'buildPkceAuthUrl requires non-empty clientId, redirectUri, state, and codeChallenge.',
    );
  }

  const url = new URL(safeBase);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (params.scope && params.scope.trim().length > 0) {
    url.searchParams.set('scope', params.scope.trim());
  }
  return url.toString();
}

/**
 * Exchanges a GitHub OAuth PKCE authorization code via a configured zero-secret
 * token exchange endpoint.
 */
export async function exchangePkceCode(
  params: ExchangePkceCodeParams,
): Promise<ExchangePkceCodeResult> {
  const safeUrl = validateTokenExchangeUrl(params.tokenExchangeUrl);
  const fetchFn = params.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  const response = await fetchFn(safeUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: params.clientId,
      code: params.code,
      code_verifier: params.codeVerifier,
      redirect_uri: params.redirectUri,
    }),
  });

  if (!response.ok) {
    throw new GitHubApiError(
      `GitHub OAuth code exchange failed (HTTP ${response.status}).`,
      response.status,
    );
  }

  const payload = (await response.json()) as Record<string, unknown>;
  const accessToken =
    typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
  if (!accessToken) {
    const oauthError =
      typeof payload.error_description === 'string'
        ? payload.error_description
        : typeof payload.error === 'string'
          ? payload.error
          : 'Token exchange response missing access_token.';
    throw new GitHubApiError(oauthError, 400);
  }

  return {
    accessToken,
    tokenType: typeof payload.token_type === 'string' ? payload.token_type : 'bearer',
    scope: typeof payload.scope === 'string' ? payload.scope : '',
  };
}

/**
 * Reads optional GitHub OAuth PKCE configuration from
 * `window.__OPENPEACH_CONSOLE_CONFIG__`.
 */
export function resolveGitHubOAuthConfig(
  config?: GitHubOAuthConsoleConfig | null,
): ResolvedGitHubOAuthConfig | null {
  let resolved = config;
  if (resolved === undefined) {
    const win = (typeof window !== 'undefined' ? window : globalThis) as Record<
      string,
      unknown
    >;
    resolved = (win.__OPENPEACH_CONSOLE_CONFIG__ ?? null) as GitHubOAuthConsoleConfig | null;
  }
  if (!resolved) return null;

  const clientId =
    typeof resolved.githubOAuthClientId === 'string'
      ? resolved.githubOAuthClientId.trim()
      : '';
  const exchangeRaw =
    typeof resolved.githubOAuthTokenExchangeUrl === 'string'
      ? resolved.githubOAuthTokenExchangeUrl.trim()
      : typeof resolved.tokenExchangeUrl === 'string'
        ? resolved.tokenExchangeUrl.trim()
        : '';

  if (!clientId || !exchangeRaw) return null;
  return {
    clientId,
    tokenExchangeUrl: validateTokenExchangeUrl(exchangeRaw),
  };
}

export function parseRepoSlug(slug: string): { owner: string; repo: string } | null {
  const trimmed = slug.trim();
  const parts = trimmed.split('/');
  if (parts.length !== 2) return null;
  const owner = parts[0]!.trim();
  const repo = parts[1]!.trim();
  if (!owner || !repo || /\s/.test(owner) || /\s/.test(repo)) return null;
  return { owner, repo };
}

function getDefaultSessionStorage(): GitHubSessionStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizeSecret(text: string, token: string | null): string {
  if (!token) return text;
  return text.split(token).join('[REDACTED]');
}

function normalizeRunSummary(
  raw: Record<string, unknown>,
  artifactCount?: number,
): GitHubWorkflowRunSummary {
  const id = typeof raw.id === 'number' ? raw.id : Number(raw.id ?? 0);
  const name = typeof raw.name === 'string' ? raw.name : 'Workflow Run';
  const status = typeof raw.status === 'string' ? raw.status : 'unknown';
  const conclusion = typeof raw.conclusion === 'string' ? raw.conclusion : null;
  const html_url = validateGitHubHtmlUrl(raw.html_url);
  const head_branch = typeof raw.head_branch === 'string' ? raw.head_branch : null;
  const head_sha = typeof raw.head_sha === 'string' ? raw.head_sha : null;
  const created_at = typeof raw.created_at === 'string' ? raw.created_at : null;
  const updated_at = typeof raw.updated_at === 'string' ? raw.updated_at : null;

  const summary: GitHubWorkflowRunSummary = {
    id,
    name,
    status,
    conclusion,
    html_url,
    head_branch,
    head_sha,
    created_at,
    updated_at,
  };

  if (typeof artifactCount === 'number') {
    summary.artifactCount = artifactCount;
  } else if (typeof raw.artifacts_count === 'number') {
    summary.artifactCount = raw.artifacts_count;
  }

  return summary;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Polling aborted.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Polling aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface GitHubDispatchClientOptions {
  fetchImpl?: GitHubFetchLike;
  storage?: GitHubSessionStorageLike | null;
  apiBaseUrl?: string;
}

export class GitHubDispatchClient {
  private readonly fetchImpl: GitHubFetchLike;
  private readonly storage: GitHubSessionStorageLike | null;
  private readonly apiBaseUrl: string;
  private memoryToken: string | null = null;
  private memoryRepo: string | null = null;

  constructor(options: GitHubDispatchClientOptions = {}) {
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.storage =
      options.storage !== undefined ? options.storage : getDefaultSessionStorage();
    this.apiBaseUrl = (options.apiBaseUrl ?? GITHUB_API_BASE_URL).replace(/\/+$/, '');
  }

  /**
   * Reads the Fine-Grained PAT / OAuth access token from `sessionStorage`
   * (`openpeach.gh.token`). NEVER touches `localStorage`.
   */
  getToken(): string | null {
    if (this.storage) {
      const stored = this.storage.getItem(GITHUB_STORAGE_KEYS.TOKEN);
      if (stored && stored.trim().length > 0) {
        return stored.trim();
      }
      return null;
    }
    return this.memoryToken;
  }

  hasToken(): boolean {
    return this.getToken() !== null;
  }

  /**
   * Stores the token strictly in `sessionStorage` (`openpeach.gh.token`).
   */
  setToken(token: string): void {
    const trimmed = token.trim();
    if (!trimmed) {
      this.disconnect();
      return;
    }
    if (this.storage) {
      this.storage.setItem(GITHUB_STORAGE_KEYS.TOKEN, trimmed);
    } else {
      this.memoryToken = trimmed;
    }
  }

  getRepoSlug(): string | null {
    if (this.storage) {
      const stored = this.storage.getItem(GITHUB_STORAGE_KEYS.REPO);
      return stored && stored.trim().length > 0 ? stored.trim() : null;
    }
    return this.memoryRepo;
  }

  setRepoSlug(repoSlug: string): void {
    const trimmed = repoSlug.trim();
    if (this.storage) {
      if (trimmed) {
        this.storage.setItem(GITHUB_STORAGE_KEYS.REPO, trimmed);
      } else {
        this.storage.removeItem(GITHUB_STORAGE_KEYS.REPO);
      }
    } else {
      this.memoryRepo = trimmed || null;
    }
  }

  /**
   * Clears `openpeach.gh.token` from `sessionStorage`.
   */
  disconnect(): void {
    this.memoryToken = null;
    if (this.storage) {
      this.storage.removeItem(GITHUB_STORAGE_KEYS.TOKEN);
    }
  }

  private requireToken(): string {
    const token = this.getToken();
    if (!token) {
      throw new GitHubApiError(
        `GitHub authentication required. ${GITHUB_SCOPE_HINT}`,
        401,
        GITHUB_SCOPE_HINT,
      );
    }
    return token;
  }

  private async request(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const token = this.requireToken();
    const url = `${this.apiBaseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers as Record<string, string> | undefined),
    };

    const response = await this.fetchImpl(url, {
      ...init,
      headers,
    });

    if (!response.ok) {
      let apiMessage = '';
      try {
        const body = (await response.json()) as Record<string, unknown>;
        if (typeof body.message === 'string') {
          apiMessage = body.message;
        }
      } catch {
        // Ignore non-JSON error bodies
      }

      const safeApiMessage = sanitizeSecret(apiMessage, token);
      if (response.status === 401 || response.status === 403) {
        const detail = safeApiMessage ? ` (${safeApiMessage})` : '';
        throw new GitHubApiError(
          `GitHub API authorization failed (HTTP ${response.status})${detail}. ${GITHUB_SCOPE_HINT}`,
          response.status,
          GITHUB_SCOPE_HINT,
        );
      }

      const detail = safeApiMessage ? `: ${safeApiMessage}` : '';
      throw new GitHubApiError(
        `GitHub API request failed (HTTP ${response.status})${detail}`,
        response.status,
      );
    }

    return response;
  }

  /**
   * Validates the stored token via `GET /user`.
   */
  async validateToken(): Promise<GitHubUserProfile> {
    const response = await this.request('/user', { method: 'GET' });
    const data = (await response.json()) as Record<string, unknown>;
    return {
      login: typeof data.login === 'string' ? data.login : '',
      name: typeof data.name === 'string' ? data.name : null,
      avatarUrl: typeof data.avatar_url === 'string' ? data.avatar_url : null,
    };
  }

  /**
   * Triggers a GitHub Actions `workflow_dispatch` event.
   * Expects HTTP 204 No Content.
   */
  async dispatchWorkflow(
    params: GitHubDispatchWorkflowParams,
  ): Promise<GitHubDispatchWorkflowResult> {
    const owner = encodeURIComponent(params.owner.trim());
    const repo = encodeURIComponent(params.repo.trim());
    const workflowId = encodeURIComponent(
      (params.workflowId ?? DEFAULT_GITHUB_WORKFLOW_ID).trim(),
    );
    const ref = params.ref.trim();

    if (!owner || !repo || !ref) {
      throw new GitHubApiError(
        'dispatchWorkflow requires non-empty owner, repo, and ref.',
        400,
      );
    }

    const serializedInputs: Record<string, string> = {};
    if (params.inputs) {
      for (const [key, value] of Object.entries(params.inputs)) {
        if (value === undefined) continue;
        serializedInputs[key] = typeof value === 'boolean' ? String(value) : String(value);
      }
    }

    const response = await this.request(
      `/repos/${owner}/${repo}/actions/workflows/${workflowId}/dispatches`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ref,
          inputs: serializedInputs,
        }),
      },
    );

    if (response.status !== 204) {
      throw new GitHubApiError(
        `Expected HTTP 204 from workflow_dispatch, received HTTP ${response.status}.`,
        response.status,
      );
    }

    return {
      ok: true,
      status: 204,
      owner: params.owner.trim(),
      repo: params.repo.trim(),
      workflowId: (params.workflowId ?? DEFAULT_GITHUB_WORKFLOW_ID).trim(),
      ref,
    };
  }

  /**
   * Lists recent workflow runs via
   * `GET /repos/{owner}/{repo}/actions/workflows/{workflowId}/runs`.
   */
  async listRecentRuns(
    params: GitHubListRecentRunsParams,
  ): Promise<GitHubWorkflowRunSummary[]> {
    const owner = encodeURIComponent(params.owner.trim());
    const repo = encodeURIComponent(params.repo.trim());
    const workflowId = encodeURIComponent(
      (params.workflowId ?? DEFAULT_GITHUB_WORKFLOW_ID).trim(),
    );
    const perPage = Math.max(1, Math.min(100, Math.floor(params.perPage ?? 10)));

    const response = await this.request(
      `/repos/${owner}/${repo}/actions/workflows/${workflowId}/runs?per_page=${perPage}`,
      { method: 'GET' },
    );
    const payload = (await response.json()) as Record<string, unknown>;
    const rawRuns = Array.isArray(payload.workflow_runs) ? payload.workflow_runs : [];
    return rawRuns
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => normalizeRunSummary(item));
  }

  /**
   * Polls `GET /repos/{owner}/{repo}/actions/runs/{runId}` until
   * `status === 'completed'`, aborted via `signal`, or `maxAttempts` reached.
   */
  async pollRunStatus(
    params: GitHubPollRunStatusParams,
  ): Promise<GitHubWorkflowRunSummary> {
    const owner = encodeURIComponent(params.owner.trim());
    const repo = encodeURIComponent(params.repo.trim());
    const runId = encodeURIComponent(String(params.runId).trim());
    const intervalMs = params.intervalMs ?? 3000;
    const maxAttempts = Math.max(1, Math.floor(params.maxAttempts ?? 60));

    let latest: GitHubWorkflowRunSummary | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (params.signal?.aborted) {
        throw new DOMException('Polling aborted.', 'AbortError');
      }

      const response = await this.request(
        `/repos/${owner}/${repo}/actions/runs/${runId}`,
        { method: 'GET', signal: params.signal },
      );
      const rawRun = (await response.json()) as Record<string, unknown>;

      let artifactCount: number | undefined;
      if (params.includeArtifacts && rawRun.status === 'completed') {
        try {
          const artifactsRes = await this.request(
            `/repos/${owner}/${repo}/actions/runs/${runId}/artifacts`,
            { method: 'GET', signal: params.signal },
          );
          const artifactsData = (await artifactsRes.json()) as Record<string, unknown>;
          if (typeof artifactsData.total_count === 'number') {
            artifactCount = artifactsData.total_count;
          } else if (Array.isArray(artifactsData.artifacts)) {
            artifactCount = artifactsData.artifacts.length;
          }
        } catch {
          // Artifact count is optional; do not fail run polling if unavailable.
        }
      }

      if (params.signal?.aborted) {
        throw new DOMException('Polling aborted.', 'AbortError');
      }
      latest = normalizeRunSummary(rawRun, artifactCount);
      params.onUpdate?.(latest);

      if (latest.status === 'completed') {
        return latest;
      }

      if (attempt < maxAttempts - 1) {
        await sleepWithAbort(intervalMs, params.signal);
      }
    }

    return latest!;
  }
}

export interface MountGitHubDispatchPanelOptions {
  client: GitHubDispatchClient;
  root: HTMLElement;
  doc?: Document;
  oauthConfig?: GitHubOAuthConsoleConfig | null;
  defaultWorkflowId?: string;
  defaultRef?: string;
  defaultDevice?: string;
  defaultBackend?: string;
  onStartOAuth?: (authUrl: string, pkce: GitHubPkcePair, state: string) => void;
  onDispatched?: (result: GitHubDispatchWorkflowResult) => void;
}

export interface MountedGitHubDispatchPanel {
  client: GitHubDispatchClient;
  renderRuns: (runs: readonly GitHubWorkflowRunSummary[]) => void;
  setStatus: (message: string, isError?: boolean) => void;
  unmount: () => void;
  elements: {
    root: HTMLElement;
    tokenInput: HTMLInputElement;
    connectButton: HTMLButtonElement;
    disconnectButton: HTMLButtonElement;
    oauthButton: HTMLButtonElement | null;
    repoInput: HTMLInputElement;
    refInput: HTMLInputElement;
    deviceInput: HTMLInputElement;
    backendInput: HTMLInputElement;
    publishPreviewInput: HTMLInputElement;
    dispatchButton: HTMLButtonElement;
    statusText: HTMLElement;
    runsList: HTMLElement;
  };
}

function clearChildren(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/**
 * Mounts the browser GitHub Actions `workflow_dispatch` panel into `root`.
 *
 * Security invariant: ALL GitHub API text (`login`, run `name`, `status`,
 * `conclusion`, `head_branch`, errors) is rendered strictly via `textContent`
 * (NEVER `innerHTML`), and every `html_url` link is validated to start with
 * `https://github.com/`.
 */
export function mountGitHubDispatchPanel(
  options: MountGitHubDispatchPanelOptions,
): MountedGitHubDispatchPanel {
  const { client, root } = options;
  const doc = options.doc ?? root.ownerDocument ?? document;
  const oauthResolved = resolveGitHubOAuthConfig(options.oauthConfig);

  clearChildren(root);

  const heading = doc.createElement('div');
  heading.className = 'gh-dispatch-heading';
  heading.textContent = 'GitHub Actions Dispatch';

  const authRow = doc.createElement('div');
  authRow.className = 'gh-dispatch-auth';

  const tokenInput = doc.createElement('input');
  tokenInput.type = 'password';
  tokenInput.className = 'gh-dispatch-token';
  tokenInput.placeholder = 'Fine-Grained PAT (sessionStorage only)';
  tokenInput.setAttribute('autocomplete', 'off');
  authRow.appendChild(tokenInput);

  const connectButton = doc.createElement('button');
  connectButton.type = 'button';
  connectButton.className = 'gh-dispatch-connect';
  connectButton.textContent = 'Connect';
  authRow.appendChild(connectButton);

  const disconnectButton = doc.createElement('button');
  disconnectButton.type = 'button';
  disconnectButton.className = 'gh-dispatch-disconnect';
  disconnectButton.textContent = 'Disconnect';
  disconnectButton.hidden = !client.hasToken();
  authRow.appendChild(disconnectButton);

  let oauthButton: HTMLButtonElement | null = null;
  if (oauthResolved) {
    oauthButton = doc.createElement('button');
    oauthButton.type = 'button';
    oauthButton.className = 'gh-dispatch-oauth';
    oauthButton.textContent = 'Sign in with GitHub (PKCE)';
    authRow.appendChild(oauthButton);
  }

  const formRow = doc.createElement('div');
  formRow.className = 'gh-dispatch-form';

  const repoInput = doc.createElement('input');
  repoInput.type = 'text';
  repoInput.className = 'gh-dispatch-repo';
  repoInput.placeholder = 'owner/repo';
  repoInput.value = client.getRepoSlug() ?? '';
  formRow.appendChild(repoInput);

  const refInput = doc.createElement('input');
  refInput.type = 'text';
  refInput.className = 'gh-dispatch-ref';
  refInput.placeholder = 'main';
  refInput.value = options.defaultRef ?? 'main';
  formRow.appendChild(refInput);

  const deviceInput = doc.createElement('input');
  deviceInput.type = 'text';
  deviceInput.className = 'gh-dispatch-device';
  deviceInput.placeholder = 'iphone-17-pro';
  deviceInput.value = options.defaultDevice ?? 'iphone-17-pro';
  formRow.appendChild(deviceInput);

  const backendInput = doc.createElement('input');
  backendInput.type = 'text';
  backendInput.className = 'gh-dispatch-backend';
  backendInput.placeholder = 'auto';
  backendInput.value = options.defaultBackend ?? 'auto';
  formRow.appendChild(backendInput);

  const publishPreviewInput = doc.createElement('input');
  publishPreviewInput.type = 'checkbox';
  publishPreviewInput.className = 'gh-dispatch-publish-preview';
  publishPreviewInput.checked = true;
  formRow.appendChild(publishPreviewInput);

  const dispatchButton = doc.createElement('button');
  dispatchButton.type = 'button';
  dispatchButton.className = 'gh-dispatch-trigger';
  dispatchButton.textContent = 'Dispatch Workflow';
  formRow.appendChild(dispatchButton);

  const statusText = doc.createElement('div');
  statusText.className = 'gh-dispatch-status';

  const runsList = doc.createElement('ul');
  runsList.className = 'gh-dispatch-runs';

  root.appendChild(heading);
  root.appendChild(authRow);
  root.appendChild(formRow);
  root.appendChild(statusText);
  root.appendChild(runsList);

  const setStatus = (message: string, isError = false): void => {
    statusText.textContent = message;
    statusText.setAttribute('data-state', isError ? 'error' : 'info');
  };

  const renderRuns = (runs: readonly GitHubWorkflowRunSummary[]): void => {
    clearChildren(runsList);
    for (const run of runs) {
      const li = doc.createElement('li');
      li.className = 'gh-dispatch-run-item';

      const nameSpan = doc.createElement('span');
      nameSpan.className = 'gh-dispatch-run-name';
      nameSpan.textContent = run.name;
      li.appendChild(nameSpan);

      if (run.head_branch) {
        const branchSpan = doc.createElement('span');
        branchSpan.className = 'gh-dispatch-run-branch';
        branchSpan.textContent = run.head_branch;
        li.appendChild(branchSpan);
      }

      const statusSpan = doc.createElement('span');
      statusSpan.className = 'gh-dispatch-run-status';
      statusSpan.textContent = run.conclusion
        ? `${run.status} (${run.conclusion})`
        : run.status;
      li.appendChild(statusSpan);

      if (typeof run.artifactCount === 'number') {
        const artifactSpan = doc.createElement('span');
        artifactSpan.className = 'gh-dispatch-run-artifacts';
        artifactSpan.textContent = `${run.artifactCount} artifacts`;
        li.appendChild(artifactSpan);
      }

      const safeUrl = validateGitHubHtmlUrl(run.html_url);
      if (safeUrl) {
        const link = doc.createElement('a');
        link.className = 'gh-dispatch-run-link';
        link.href = safeUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'View on GitHub';
        li.appendChild(link);
      }

      runsList.appendChild(li);
    }
  };

  let authGeneration = 0;
  let unmounted = false;

  const onConnectClick = async (): Promise<void> => {
    const generation = ++authGeneration;
    const rawToken = tokenInput.value.trim();
    if (rawToken) {
      client.setToken(rawToken);
      tokenInput.value = '';
    }
    try {
      const user = await client.validateToken();
      if (unmounted || generation !== authGeneration || !client.hasToken()) {
        return;
      }
      disconnectButton.hidden = false;
      setStatus(`Connected as ${user.login}`);
    } catch (err) {
      if (unmounted || generation !== authGeneration) {
        return;
      }
      setStatus(err instanceof Error ? err.message : 'GitHub token validation failed.', true);
    }
  };

  const onDisconnectClick = (): void => {
    authGeneration += 1;
    client.disconnect();
    disconnectButton.hidden = true;
    clearChildren(runsList);
    setStatus('Disconnected from GitHub.');
  };

  const onOAuthClick = async (): Promise<void> => {
    if (!oauthResolved) return;
    const pkce = await generatePkcePair();
    const stateBytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(stateBytes);
    const state = bytesToBase64Url(stateBytes);
    const redirectUri =
      typeof window !== 'undefined' && window.location?.href
        ? window.location.href.split('#')[0]!.split('?')[0]!
        : 'https://localhost/';
    const authUrl = buildPkceAuthUrl({
      clientId: oauthResolved.clientId,
      redirectUri,
      state,
      codeChallenge: pkce.codeChallenge,
      scope: 'repo workflow',
    });
    options.onStartOAuth?.(authUrl, pkce, state);
  };

  const onDispatchClick = async (): Promise<void> => {
    const generation = authGeneration;
    const slug = repoInput.value.trim();
    const parsedRepo = parseRepoSlug(slug);
    if (!parsedRepo) {
      setStatus('Enter a valid repository in "owner/repo" format.', true);
      return;
    }
    client.setRepoSlug(`${parsedRepo.owner}/${parsedRepo.repo}`);

    try {
      const result = await client.dispatchWorkflow({
        owner: parsedRepo.owner,
        repo: parsedRepo.repo,
        workflowId: options.defaultWorkflowId ?? DEFAULT_GITHUB_WORKFLOW_ID,
        ref: refInput.value.trim() || 'main',
        inputs: {
          device: deviceInput.value.trim() || undefined,
          backend: backendInput.value.trim() || undefined,
          publish_preview: publishPreviewInput.checked,
        },
      });
      if (unmounted || generation !== authGeneration || !client.hasToken()) {
        return;
      }
      setStatus(
        `Dispatched ${result.workflowId} on ${result.owner}/${result.repo}@${result.ref}.`,
      );
      options.onDispatched?.(result);
    } catch (err) {
      if (unmounted || generation !== authGeneration) {
        return;
      }
      setStatus(err instanceof Error ? err.message : 'Workflow dispatch failed.', true);
    }
  };

  connectButton.addEventListener('click', onConnectClick);
  disconnectButton.addEventListener('click', onDisconnectClick);
  dispatchButton.addEventListener('click', onDispatchClick);
  if (oauthButton) {
    oauthButton.addEventListener('click', onOAuthClick);
  }

  return {
    client,
    renderRuns,
    setStatus,
    unmount: () => {
      unmounted = true;
      authGeneration += 1;
      connectButton.removeEventListener('click', onConnectClick);
      disconnectButton.removeEventListener('click', onDisconnectClick);
      dispatchButton.removeEventListener('click', onDispatchClick);
      if (oauthButton) {
        oauthButton.removeEventListener('click', onOAuthClick);
      }
    },
    elements: {
      root,
      tokenInput,
      connectButton,
      disconnectButton,
      oauthButton,
      repoInput,
      refInput,
      deviceInput,
      backendInput,
      publishPreviewInput,
      dispatchButton,
      statusText,
      runsList,
    },
  };
}
