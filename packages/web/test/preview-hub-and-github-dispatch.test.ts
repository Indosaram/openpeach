import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_PREVIEW_MANIFEST_URL,
  PreviewHubController,
  assertSafePreviewNavigationUrl,
  filterPreviewEntries,
  mountPreviewHub,
  resolveManifestUrl,
  validatePreviewNavigationUrl,
  type PreviewManifestEntry,
  type PreviewManifestV1,
} from '../src/preview-hub-controller.ts';
import {
  DEFAULT_GITHUB_WORKFLOW_ID,
  GITHUB_API_BASE_URL,
  GITHUB_STORAGE_KEYS,
  GitHubApiError,
  GitHubDispatchClient,
  buildPkceAuthUrl,
  exchangePkceCode,
  generatePkcePair,
  mountGitHubDispatchPanel,
  resolveGitHubOAuthConfig,
  validateGitHubHtmlUrl,
  type GitHubSessionStorageLike,
  type GitHubWorkflowRunSummary,
} from '../src/github-dispatch-client.ts';

// ============================================================================
// Minimal Strict DOM Stub (verifies zero `innerHTML` usage & exact DOM tree)
// ============================================================================

class StubNode {
  tagName: string;
  className = '';
  type = '';
  placeholder = '';
  value = '';
  checked = false;
  disabled = false;
  hidden = false;
  href = '';
  target = '';
  rel = '';
  private _textContent = '';
  attrs = new Map<string, string>();
  children: StubNode[] = [];
  listeners = new Map<string, Set<EventListener>>();
  ownerDocument: StubDocument;

  constructor(tagName: string, ownerDocument: StubDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._textContent = String(val);
    this.children = [];
  }

  get innerHTML(): string {
    throw new Error('innerHTML getter must not be accessed');
  }

  set innerHTML(_val: string) {
    throw new Error('innerHTML setter is forbidden; use document.createElement + textContent');
  }

  get firstChild(): StubNode | null {
    return this.children[0] ?? null;
  }

  appendChild(child: StubNode): StubNode {
    this.children.push(child);
    return child;
  }

  removeChild(child: StubNode): StubNode {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
    }
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: { type: string }): boolean {
    const set = this.listeners.get(event.type);
    if (!set) return true;
    for (const fn of set) {
      fn(event as unknown as Event);
    }
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click' });
  }
}

class StubDocument {
  createElement(tagName: string): StubNode {
    return new StubNode(tagName, this);
  }
}

function collectNodes(root: StubNode): StubNode[] {
  const out: StubNode[] = [root];
  for (const child of root.children) {
    out.push(...collectNodes(child));
  }
  return out;
}

function findNodesByTag(root: StubNode, tagName: string): StubNode[] {
  const upper = tagName.toUpperCase();
  return collectNodes(root).filter((n) => n.tagName === upper);
}

function findNodesByClass(root: StubNode, cls: string): StubNode[] {
  return collectNodes(root).filter((n) => n.className.split(/\s+/).includes(cls));
}

function createMockStorage(): GitHubSessionStorageLike & {
  store: Map<string, string>;
  calls: { op: string; key: string; value?: string }[];
} {
  const store = new Map<string, string>();
  const calls: { op: string; key: string; value?: string }[] = [];
  return {
    store,
    calls,
    getItem(key: string) {
      calls.push({ op: 'getItem', key });
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      calls.push({ op: 'setItem', key, value });
      store.set(key, value);
    },
    removeItem(key: string) {
      calls.push({ op: 'removeItem', key });
      store.delete(key);
    },
  };
}

function makeThreeBranchManifest(): PreviewManifestV1 {
  return {
    version: 1,
    updatedAt: '2026-12-19T01:00:00.000Z',
    previews: [
      {
        previewId: 'prev-main',
        project: 'Landmarks',
        branch: 'main',
        commitSha: 'a1b2c3d4e5f6',
        url: 'https://previews.example.com/landmarks/main/index.html',
        framework: 'swiftui',
        device: 'iphone-16-pro',
        pixelDiffPct: 0.0,
        updatedAt: '2026-12-19T01:00:00.000Z',
      },
      {
        previewId: 'prev-pr-42',
        project: 'StickerSmash',
        branch: 'feat/checkout-sheet',
        commitSha: '998877665544',
        prNumber: 42,
        url: '/previews/stickersmash/pr-42/index.html',
        framework: 'rn',
        device: 'pixel-9',
        pixelDiffPct: 1.42,
        updatedAt: '2026-12-19T00:45:00.000Z',
      },
      {
        previewId: 'prev-pr-77',
        project: 'ComposeNotes',
        branch: 'fix/dark-toolbar',
        commitSha: 'deadbeef0011',
        prNumber: 77,
        url: 'https://previews.example.com/composenotes/pr-77/',
        framework: 'compose',
        device: 'iphone-16',
        pixelDiffPct: 0.15,
        updatedAt: '2026-12-19T00:30:00.000Z',
      },
    ],
  };
}

// ============================================================================
// 1. Preview Hub (`previews.json`) Tests
// ============================================================================

describe('PreviewHubController & mountPreviewHub', () => {
  test('resolves manifest URL in strict priority order: ?manifest= > __OPENPEACH_CONSOLE_CONFIG__ > ./previews.json', () => {
    const fromQuery = resolveManifestUrl({
      location: {
        href: 'https://console.example.com/?manifest=https://cdn.example.com/custom.json',
        search: '?manifest=https://cdn.example.com/custom.json',
      },
      consoleConfig: {
        manifestUrl: 'https://cdn.example.com/config.json',
      },
    });
    expect(fromQuery).toEqual({
      url: 'https://cdn.example.com/custom.json',
      source: 'query',
    });

    const fromConfig = resolveManifestUrl({
      location: {
        href: 'https://console.example.com/',
        search: '',
      },
      consoleConfig: {
        manifestUrl: '/static/previews.json',
      },
    });
    expect(fromConfig).toEqual({
      url: '/static/previews.json',
      source: 'config',
    });

    const fromFallback = resolveManifestUrl({
      location: {
        href: 'https://console.example.com/',
        search: '',
      },
      consoleConfig: null,
    });
    expect(fromFallback).toEqual({
      url: DEFAULT_PREVIEW_MANIFEST_URL,
      source: 'fallback',
    });

    // Rejects unsafe ?manifest=javascript:... and falls through safely
    const rejectedQuery = resolveManifestUrl({
      location: {
        href: 'https://console.example.com/?manifest=javascript:alert(1)',
        search: '?manifest=javascript:alert(1)',
      },
      consoleConfig: {
        manifestUrl: '//evil.example.com/previews.json',
      },
    });
    expect(rejectedQuery).toEqual({
      url: DEFAULT_PREVIEW_MANIFEST_URL,
      source: 'fallback',
    });
  });

  test('loads mock previews.json with 3 branches, filters by PR #42, and navigates via top-level callback (zero iframes)', async () => {
    const manifest = makeThreeBranchManifest();
    const navigatedUrls: string[] = [];
    const copiedLinks: string[] = [];
    let fetchCount = 0;

    const controller = new PreviewHubController({
      env: {
        location: {
          href: 'https://previews.example.com/',
          search: '',
        },
      },
      fetchImpl: async () => {
        fetchCount++;
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      navigate: (url) => {
        navigatedUrls.push(url);
      },
    });

    const doc = new StubDocument();
    const root = doc.createElement('div');
    const hub = mountPreviewHub({
      controller,
      root: root as unknown as HTMLElement,
      doc: doc as unknown as Document,
      clipboard: {
        writeText: (text) => {
          copiedLinks.push(text);
        },
      },
    });

    await controller.load();

    expect(fetchCount).toBe(1);
    expect(controller.getState().available).toBe(true);
    expect(controller.getState().error).toBeNull();
    expect(controller.getState().previews).toHaveLength(3);
    expect(root.hidden).toBe(false);
    expect(findNodesByClass(root, 'preview-hub-item')).toHaveLength(3);

    // Filter by PR #42 via search input
    hub.elements.searchInput.value = '#42';
    (hub.elements.searchInput as unknown as StubNode).dispatchEvent({ type: 'input' });

    const filtered = controller.getFilteredPreviews();
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.previewId).toBe('prev-pr-42');
    expect(filtered[0]!.prNumber).toBe(42);
    expect(findNodesByClass(root, 'preview-hub-item')).toHaveLength(1);

    // Click select button -> triggers top-level navigate callback
    const selectBtns = findNodesByClass(root, 'preview-hub-select');
    expect(selectBtns).toHaveLength(1);
    selectBtns[0]!.click();

    expect(navigatedUrls).toEqual(['/previews/stickersmash/pr-42/index.html']);
    expect(controller.getState().activePreviewId).toBe('prev-pr-42');

    // Verify ZERO <iframe> elements exist anywhere in the mounted Preview Hub
    expect(findNodesByTag(root, 'iframe')).toHaveLength(0);

    // Copy link button copies the validated URL
    const copyBtns = findNodesByClass(root, 'preview-hub-copy');
    expect(copyBtns).toHaveLength(1);
    copyBtns[0]!.click();
    expect(copiedLinks).toEqual(['/previews/stickersmash/pr-42/index.html']);

    // Refresh button triggers reload
    (hub.elements.refreshButton as unknown as StubNode).click();
    await Promise.resolve();
    expect(fetchCount).toBe(2);

    hub.unmount();
  });

  test('filters by project, branch, commitSha, framework, and device', () => {
    const entries = makeThreeBranchManifest().previews;
    expect(filterPreviewEntries(entries, 'Landmarks').map((e) => e.previewId)).toEqual([
      'prev-main',
    ]);
    expect(filterPreviewEntries(entries, 'dark-toolbar').map((e) => e.previewId)).toEqual([
      'prev-pr-77',
    ]);
    expect(filterPreviewEntries(entries, 'deadbeef').map((e) => e.previewId)).toEqual([
      'prev-pr-77',
    ]);
    expect(filterPreviewEntries(entries, 'swiftui').map((e) => e.previewId)).toEqual([
      'prev-main',
    ]);
    expect(filterPreviewEntries(entries, 'pixel-9').map((e) => e.previewId)).toEqual([
      'prev-pr-42',
    ]);
    expect(filterPreviewEntries(entries, 'PR #42').map((e) => e.previewId)).toEqual([
      'prev-pr-42',
    ]);
  });

  test('auto-hides cleanly with zero errors when previews.json returns 404 or fallback network fails', async () => {
    const controller404 = new PreviewHubController({
      env: { location: { href: 'http://127.0.0.1:4173/', search: '' } },
      fetchImpl: async () => new Response('Not Found', { status: 404 }),
    });

    const doc = new StubDocument();
    const root = doc.createElement('div');
    const hub = mountPreviewHub({
      controller: controller404,
      root: root as unknown as HTMLElement,
      doc: doc as unknown as Document,
    });

    const result = await controller404.load();
    expect(result).toBeNull();
    expect(controller404.getState().available).toBe(false);
    expect(controller404.getState().loading).toBe(false);
    expect(controller404.getState().error).toBeNull();
    expect(root.hidden).toBe(true);
    hub.unmount();

    const controllerOffline = new PreviewHubController({
      env: { location: { href: 'http://127.0.0.1:4173/', search: '' } },
      fetchImpl: async () => {
        throw new Error('Network offline');
      },
    });
    await controllerOffline.load();
    expect(controllerOffline.getState().available).toBe(false);
    expect(controllerOffline.getState().error).toBeNull();
  });

  test('rejects javascript:, data:, and protocol-relative // URLs in both validator and navigation', async () => {
    expect(validatePreviewNavigationUrl('javascript:alert(1)')).toBeNull();
    expect(validatePreviewNavigationUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(validatePreviewNavigationUrl('//evil.example.com/phish')).toBeNull();
    expect(validatePreviewNavigationUrl('/\\evil.example.com/phish')).toBeNull();
    expect(validatePreviewNavigationUrl('https://ok.example.com/p/1')).toBe(
      'https://ok.example.com/p/1',
    );
    expect(validatePreviewNavigationUrl('/previews/pr-1/')).toBe('/previews/pr-1/');
    expect(() => assertSafePreviewNavigationUrl('javascript:alert(1)')).toThrow(/Disallowed/);

    const navigated: string[] = [];
    const controller = new PreviewHubController({
      env: { location: { href: 'https://previews.example.com/', search: '' } },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            version: 1,
            updatedAt: '2026-12-19T01:00:00.000Z',
            previews: [
              {
                previewId: 'bad-js',
                project: 'App',
                branch: 'xss',
                url: 'javascript:alert(1)',
                framework: 'rn',
                device: 'iphone-16-pro',
                updatedAt: '2026-12-19T01:00:00.000Z',
              },
            ],
          }),
          { status: 200 },
        ),
      navigate: (url) => navigated.push(url),
    });

    // Manifest validation rejects javascript: URL
    const loaded = await controller.load();
    expect(loaded).toBeNull();
    expect(controller.getState().available).toBe(false);
    expect(controller.getState().error).toMatch(/disallowed URL protocol/i);

    // Direct navigation also rejects javascript: URL
    const unsafeEntry: PreviewManifestEntry = {
      previewId: 'bad-direct',
      project: 'App',
      branch: 'main',
      url: 'javascript:alert(1)',
      framework: 'rn',
      device: 'iphone-16-pro',
      updatedAt: '2026-12-19T01:00:00.000Z',
    };
    expect(controller.selectPreview(unsafeEntry)).toBe(false);
    expect(controller.navigateToUrl('javascript:alert(1)')).toBe(false);
    expect(controller.navigateToUrl('//evil.com/x')).toBe(false);
    expect(navigated).toHaveLength(0);
  });

  test('renders <img src=x onerror=alert(1)> in branch/project literally via textContent (zero <img> elements)', async () => {
    const xssPayload = '<img src=x onerror=alert(1)>';
    const manifest: PreviewManifestV1 = {
      version: 1,
      updatedAt: '2026-12-19T01:00:00.000Z',
      previews: [
        {
          previewId: 'prev-xss',
          project: xssPayload,
          branch: `feat/${xssPayload}`,
          commitSha: '1234567890',
          prNumber: 99,
          url: '/previews/xss-test/',
          framework: 'swiftui',
          device: 'iphone-16-pro',
          pixelDiffPct: 0.5,
          updatedAt: '2026-12-19T01:00:00.000Z',
        },
      ],
    };

    const controller = new PreviewHubController({
      env: { location: { href: 'https://previews.example.com/', search: '' } },
      fetchImpl: async () => new Response(JSON.stringify(manifest), { status: 200 }),
    });

    const doc = new StubDocument();
    const root = doc.createElement('div');
    mountPreviewHub({
      controller,
      root: root as unknown as HTMLElement,
      doc: doc as unknown as Document,
    });

    await controller.load();

    // StubNode throws if innerHTML is ever touched; verify zero <img> elements created
    expect(findNodesByTag(root, 'img')).toHaveLength(0);

    const projectNode = findNodesByClass(root, 'preview-hub-project')[0]!;
    const branchNode = findNodesByClass(root, 'preview-hub-branch')[0]!;
    expect(projectNode.textContent).toBe(xssPayload);
    expect(branchNode.textContent).toBe(`feat/${xssPayload}`);
  });
});

// ============================================================================
// 2. GitHub Actions `workflow_dispatch` Client & Panel Tests
// ============================================================================

describe('GitHubDispatchClient, PKCE Helpers & mountGitHubDispatchPanel', () => {
  test('stores PAT strictly in sessionStorage (zero localStorage calls) and clears on disconnect()', () => {
    const session = createMockStorage();
    let localStorageAccessed = false;
    const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        localStorageAccessed = true;
        throw new Error('localStorage must NEVER be accessed');
      },
    });

    try {
      const client = new GitHubDispatchClient({ storage: session });
      client.setToken('github_pat_secret_12345');
      client.setRepoSlug('acme/mobile-app');

      expect(session.store.get(GITHUB_STORAGE_KEYS.TOKEN)).toBe('github_pat_secret_12345');
      expect(session.store.get(GITHUB_STORAGE_KEYS.REPO)).toBe('acme/mobile-app');
      expect(client.hasToken()).toBe(true);
      expect(client.getToken()).toBe('github_pat_secret_12345');

      client.disconnect();
      expect(session.store.has(GITHUB_STORAGE_KEYS.TOKEN)).toBe(false);
      expect(client.hasToken()).toBe(false);
      expect(client.getToken()).toBeNull();
      expect(localStorageAccessed).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: prevLocalStorage,
      });
    }
  });

  test('validateToken() calls GET /user and dispatchWorkflow() calls POST dispatches expecting 204', async () => {
    const session = createMockStorage();
    const requests: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];

    const client = new GitHubDispatchClient({
      storage: session,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const body = typeof init?.body === 'string' ? init.body : undefined;
        requests.push({ url, method, headers, body });

        if (url === `${GITHUB_API_BASE_URL}/user`) {
          return new Response(
            JSON.stringify({
              login: 'octocat',
              name: 'The Octocat',
              avatar_url: 'https://avatars.githubusercontent.com/u/1',
            }),
            { status: 200 },
          );
        }

        if (
          url ===
          `${GITHUB_API_BASE_URL}/repos/acme/mobile/actions/workflows/${DEFAULT_GITHUB_WORKFLOW_ID}/dispatches`
        ) {
          return new Response(null, { status: 204 });
        }

        return new Response('Not Found', { status: 404 });
      },
    });

    client.setToken('ghp_valid_token_abc');

    const user = await client.validateToken();
    expect(user).toEqual({
      login: 'octocat',
      name: 'The Octocat',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    });

    const dispatched = await client.dispatchWorkflow({
      owner: 'acme',
      repo: 'mobile',
      ref: 'feat/pr-42',
      inputs: {
        device: 'iphone-16-pro',
        backend: 'xenoci',
        publish_preview: true,
      },
    });

    expect(dispatched).toEqual({
      ok: true,
      status: 204,
      owner: 'acme',
      repo: 'mobile',
      workflowId: 'openpeach.yml',
      ref: 'feat/pr-42',
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]!.headers.Authorization).toBe('Bearer ghp_valid_token_abc');
    expect(requests[1]!.method).toBe('POST');
    expect(JSON.parse(requests[1]!.body!)).toEqual({
      ref: 'feat/pr-42',
      inputs: {
        device: 'iphone-16-pro',
        backend: 'xenoci',
        publish_preview: 'true',
      },
    });
  });

  test('pollRunStatus transitions queued -> in_progress -> completed/success with artifactCount and html_url validation', async () => {
    const session = createMockStorage();
    let pollStep = 0;
    const states = [
      {
        id: 9001,
        name: 'OpenPeach Verify',
        status: 'queued',
        conclusion: null,
        html_url: 'https://github.com/acme/mobile/actions/runs/9001',
        head_branch: 'main',
        head_sha: 'abc1234',
      },
      {
        id: 9001,
        name: 'OpenPeach Verify',
        status: 'in_progress',
        conclusion: null,
        html_url: 'https://github.com/acme/mobile/actions/runs/9001',
        head_branch: 'main',
        head_sha: 'abc1234',
      },
      {
        id: 9001,
        name: 'OpenPeach Verify',
        status: 'completed',
        conclusion: 'success',
        html_url: 'https://github.com/acme/mobile/actions/runs/9001',
        head_branch: 'main',
        head_sha: 'abc1234',
      },
    ];

    const client = new GitHubDispatchClient({
      storage: session,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/runs/9001/artifacts')) {
          return new Response(JSON.stringify({ total_count: 3, artifacts: [] }), { status: 200 });
        }
        const payload = states[Math.min(pollStep++, states.length - 1)]!;
        return new Response(JSON.stringify(payload), { status: 200 });
      },
    });

    client.setToken('ghp_poll_token');
    const observed: string[] = [];

    const finalRun = await client.pollRunStatus({
      owner: 'acme',
      repo: 'mobile',
      runId: 9001,
      intervalMs: 1,
      maxAttempts: 5,
      includeArtifacts: true,
      onUpdate: (run) => {
        observed.push(`${run.status}:${run.conclusion ?? 'null'}`);
      },
    });

    expect(observed).toEqual([
      'queued:null',
      'in_progress:null',
      'completed:success',
    ]);
    expect(finalRun.status).toBe('completed');
    expect(finalRun.conclusion).toBe('success');
    expect(finalRun.html_url).toBe('https://github.com/acme/mobile/actions/runs/9001');
    expect(finalRun.artifactCount).toBe(3);
  });

  test('PKCE helpers generate S256 pair, build GitHub OAuth URL, and exchange code', async () => {
    const pkce = await generatePkcePair();
    expect(pkce.codeChallengeMethod).toBe('S256');
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(40);
    expect(pkce.codeChallenge.length).toBeGreaterThanOrEqual(40);
    expect(pkce.codeChallenge).not.toBe(pkce.codeVerifier);

    const authUrl = buildPkceAuthUrl({
      clientId: 'Iv1.testclientid',
      redirectUri: 'https://console.example.com/oauth/callback',
      state: 'csrf-state-xyz',
      codeChallenge: pkce.codeChallenge,
      scope: 'repo workflow',
    });

    const parsed = new URL(authUrl);
    expect(parsed.origin).toBe('https://github.com');
    expect(parsed.pathname).toBe('/login/oauth/authorize');
    expect(parsed.searchParams.get('client_id')).toBe('Iv1.testclientid');
    expect(parsed.searchParams.get('redirect_uri')).toBe(
      'https://console.example.com/oauth/callback',
    );
    expect(parsed.searchParams.get('state')).toBe('csrf-state-xyz');
    expect(parsed.searchParams.get('code_challenge')).toBe(pkce.codeChallenge);
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('scope')).toBe('repo workflow');

    const capturedBodies: Record<string, unknown>[] = [];
    const exchanged = await exchangePkceCode({
      tokenExchangeUrl: 'https://auth.example.com/github/exchange',
      clientId: 'Iv1.testclientid',
      code: 'gh_auth_code_999',
      codeVerifier: pkce.codeVerifier,
      redirectUri: 'https://console.example.com/oauth/callback',
      fetchImpl: async (_url, init) => {
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(
          JSON.stringify({
            access_token: 'gho_exchanged_token_777',
            token_type: 'bearer',
            scope: 'repo,workflow',
          }),
          { status: 200 },
        );
      },
    });

    expect(exchanged).toEqual({
      accessToken: 'gho_exchanged_token_777',
      tokenType: 'bearer',
      scope: 'repo,workflow',
    });
    expect(capturedBodies[0]).toEqual({
      client_id: 'Iv1.testclientid',
      code: 'gh_auth_code_999',
      code_verifier: pkce.codeVerifier,
      redirect_uri: 'https://console.example.com/oauth/callback',
    });

    const resolvedConfig = resolveGitHubOAuthConfig({
      githubOAuthClientId: 'Iv1.cfg',
      githubOAuthTokenExchangeUrl: 'https://auth.example.com/exchange',
    });
    expect(resolvedConfig).toEqual({
      clientId: 'Iv1.cfg',
      tokenExchangeUrl: 'https://auth.example.com/exchange',
    });
  });

  test('surfaces actionable "Actions: Read and write" hint on 401 and 403 without ever leaking the PAT', async () => {
    const secretToken = 'github_pat_SUPER_SECRET_DO_NOT_LEAK_999';

    for (const status of [401, 403] as const) {
      const session = createMockStorage();
      const client = new GitHubDispatchClient({
        storage: session,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              message: `Resource not accessible by personal access token ${secretToken}`,
            }),
            { status },
          ),
      });
      client.setToken(secretToken);

      let caught: unknown = null;
      try {
        await client.dispatchWorkflow({
          owner: 'acme',
          repo: 'mobile',
          ref: 'main',
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(GitHubApiError);
      const apiErr = caught as GitHubApiError;
      expect(apiErr.status).toBe(status);
      expect(apiErr.message).toContain('Actions: Read and write');
      expect(apiErr.message).not.toContain(secretToken);
      expect(apiErr.hint).toContain('Actions: Read and write');
    }
  });

  test('validates html_url strictly to https://github.com/ and renders GitHub API text via textContent only', async () => {
    expect(validateGitHubHtmlUrl('https://github.com/acme/mobile/actions/runs/1')).toBe(
      'https://github.com/acme/mobile/actions/runs/1',
    );
    expect(validateGitHubHtmlUrl('http://github.com/acme/mobile/actions/runs/1')).toBeNull();
    expect(validateGitHubHtmlUrl('https://github.com.evil.com/acme/mobile')).toBeNull();
    expect(validateGitHubHtmlUrl('javascript:alert(1)')).toBeNull();
    expect(validateGitHubHtmlUrl('data:text/html,<script>alert(1)</script>')).toBeNull();

    const session = createMockStorage();
    const xssRunName = '<img src=x onerror=alert(1)>';
    const client = new GitHubDispatchClient({
      storage: session,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 101,
                name: xssRunName,
                status: 'completed',
                conclusion: 'success',
                html_url: 'https://github.com/acme/mobile/actions/runs/101',
                head_branch: `feat/${xssRunName}`,
              },
              {
                id: 102,
                name: 'Spoofed Run',
                status: 'completed',
                conclusion: 'failure',
                html_url: 'https://evil.example.com/phish/102',
                head_branch: 'main',
              },
            ],
          }),
          { status: 200 },
        ),
    });
    client.setToken('ghp_runs_token');

    const runs: GitHubWorkflowRunSummary[] = await client.listRecentRuns({
      owner: 'acme',
      repo: 'mobile',
    });

    expect(runs).toHaveLength(2);
    expect(runs[0]!.html_url).toBe('https://github.com/acme/mobile/actions/runs/101');
    expect(runs[1]!.html_url).toBeNull();

    const doc = new StubDocument();
    const root = doc.createElement('div');
    const panel = mountGitHubDispatchPanel({
      client,
      root: root as unknown as HTMLElement,
      doc: doc as unknown as Document,
    });

    panel.renderRuns(runs);

    // Zero <img> elements created from XSS payload
    expect(findNodesByTag(root, 'img')).toHaveLength(0);
    const nameNodes = findNodesByClass(root, 'gh-dispatch-run-name');
    expect(nameNodes[0]!.textContent).toBe(xssRunName);

    // Only the valid https://github.com/ run gets an <a> link
    const links = findNodesByTag(root, 'a');
    expect(links).toHaveLength(1);
    expect(links[0]!.href).toBe('https://github.com/acme/mobile/actions/runs/101');

    panel.unmount();
  });

  test('defaults workflow_dispatch device input to iphone-17-pro matching init-ci.ts choices', () => {
    const session = createMockStorage();
    const client = new GitHubDispatchClient({
      storage: session,
      fetchImpl: async () => new Response('', { status: 204 }),
    });
    const doc = new StubDocument();
    const root = doc.createElement('div');
    const panel = mountGitHubDispatchPanel({
      client,
      root: root as unknown as HTMLElement,
      doc: doc as unknown as Document,
    });

    const inputs = findNodesByTag(root, 'input');
    const deviceInput = inputs.find((el) => el.placeholder === 'iphone-17-pro');
    expect(deviceInput).toBeDefined();
    expect(deviceInput!.value).toBe('iphone-17-pro');

    panel.unmount();
  });
});
