import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_ROUTES,
  DIRECT_WORKER_STORAGE_KEYS,
  DaemonClient,
  DaemonRequestError,
  DirectWorkerClient,
  clearDirectWorkerSession,
  loadDirectWorkerSession,
  normalizeDirectWorkerBaseUrl,
  sanitizeTokenFromText,
  saveDirectWorkerSession,
  type DaemonBrowserEnv,
  type DaemonFetchLike,
  type DaemonHealthResponse,
  type DaemonRemoteProfileSummary,
  type DaemonRemoteTestResponse,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from '../src/daemon-client.ts';
import {
  NATIVE_BUILD_STEPS,
  NativeBuildController,
  copyTextToClipboard,
  extractCommandText,
  formatRemoteTestStatusMessage,
  mountNativeBuildStudio,
  resolveEffectiveBackendPreview,
} from '../src/native-build-controller.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const DAEMON_CLIENT_SRC_PATH = path.join(REPO_ROOT, 'packages/web/src/daemon-client.ts');
const CONTROLLER_SRC_PATH = path.join(REPO_ROOT, 'packages/web/src/native-build-controller.ts');

function createMockStorage(): NonNullable<DaemonBrowserEnv['sessionStorage']> & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function createNdjsonStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let idx = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(encoder.encode(chunks[idx++]!));
      } else {
        controller.close();
      }
    },
  });
}

function makeHealth(overrides: Partial<DaemonHealthResponse> = {}): DaemonHealthResponse {
  return {
    ok: true,
    version: DAEMON_PROTOCOL_VERSION,
    pid: 4242,
    platform: 'darwin',
    arch: 'arm64',
    activeProjectId: 'proj-alpha',
    capabilities: {
      localXcode: true,
      xenociBox: true,
      remoteWorkerConfigured: false,
      ...(overrides.capabilities ?? {}),
    },
    ...overrides,
  };
}

function makeEnv(
  storage = createMockStorage(),
  baseUrl = 'http://127.0.0.1:4791',
  token = 'op_daemon_tok_1234567890'
): DaemonBrowserEnv {
  return {
    location: {
      origin: baseUrl,
      href: `${baseUrl}/`,
      pathname: '/',
      search: '',
      hash: '',
      protocol: 'http:',
      hostname: '127.0.0.1',
      port: '4791',
    },
    sessionStorage: storage,
    daemonBootstrap: {
      baseUrl,
      token,
      activeProjectId: 'proj-alpha',
    },
  };
}

class StubElement {
  id: string;
  tagName: string;
  hidden = false;
  disabled = false;
  value = '';
  src = '';
  textContent = '';
  scrollTop = 0;
  scrollHeight = 120;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  classes = new Set<string>();
  children: StubElement[] = [];
  listeners = new Map<string, Set<EventListener>>();

  constructor(tagName: string, id = '', dataset: Record<string, string> = {}) {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.dataset = { ...dataset };
  }

  get options(): StubElement[] {
    return this.children;
  }

  set innerHTML(_val: string) {
    this.children = [];
  }

  appendChild(child: StubElement): StubElement {
    this.children.push(child);
    if (this.tagName === 'SELECT' && !this.value) {
      this.value = child.value;
    }
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  classList = {
    add: (cls: string) => this.classes.add(cls),
    remove: (cls: string) => this.classes.delete(cls),
    contains: (cls: string) => this.classes.has(cls),
    toggle: (cls: string, force?: boolean) => {
      if (force === undefined) {
        if (this.classes.has(cls)) {
          this.classes.delete(cls);
          return false;
        }
        this.classes.add(cls);
        return true;
      }
      if (force) this.classes.add(cls);
      else this.classes.delete(cls);
      return force;
    },
  };

  addEventListener(type: string, handler: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(handler);
  }

  removeEventListener(type: string, handler: EventListener): void {
    this.listeners.get(type)?.delete(handler);
  }

  dispatchEvent(type: string, event: Partial<Event> = {}): void {
    const handlers = this.listeners.get(type);
    if (!handlers) return;
    const ev = {
      type,
      stopPropagation() {},
      ...event,
    } as Event;
    for (const fn of handlers) {
      fn(ev);
    }
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  matchesSelector(selector: string): boolean {
    const parts = selector.split(',').map((s) => s.trim());
    for (const part of parts) {
      if (part === '[data-backend]' && 'backend' in this.dataset) return true;
      if (part === '[data-step]' && 'step' in this.dataset) return true;
      if (part === '.backend-cap-dot' && this.classes.has('backend-cap-dot')) return true;
      if (part === '.daemon-cmd-hint' && this.classes.has('daemon-cmd-hint')) return true;
      if (part === '[data-copy-cmd]' && 'copyCmd' in this.dataset) return true;
      if (part === '.btn-copy-cmd' && this.classes.has('btn-copy-cmd')) return true;
      if (part === 'button' && this.tagName === 'BUTTON') return true;
      if (part === 'code' && this.tagName === 'CODE') return true;
    }
    return false;
  }

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): StubElement[] {
    const out: StubElement[] = [];
    const visit = (el: StubElement) => {
      for (const ch of el.children) {
        if (ch.matchesSelector(selector)) {
          out.push(ch);
        }
        visit(ch);
      }
    };
    visit(this);
    return out;
  }
}

function createFullStudioStubDocument() {
  const byId = new Map<string, StubElement>();
  const root = new StubElement('div', 'root');

  const register = (tag: string, id: string, dataset: Record<string, string> = {}) => {
    const el = new StubElement(tag, id, dataset);
    byId.set(id, el);
    root.appendChild(el);
    return el;
  };

  const projectSwitcher = register('div', 'project-switcher');
  projectSwitcher.hidden = true;
  const projectSelector = new StubElement('select', 'project-selector');
  byId.set('project-selector', projectSelector);
  projectSwitcher.appendChild(projectSelector);

  register('button', 'btn-daemon-pair');
  register('div', 'daemon-pairing-popover');
  register('span', 'daemon-pair-status');
  register('input', 'daemon-pair-url');
  register('input', 'daemon-pair-token');
  register('button', 'btn-daemon-connect');
  const btnDisconnect = register('button', 'btn-daemon-disconnect');
  btnDisconnect.hidden = true;
  register('div', 'daemon-pair-error');

  register('button', 'btn-toggle-native-build');
  register('button', 'btn-close-native-build');
  register('aside', 'native-build-drawer');
  register('span', 'native-build-conn-badge');
  register('section', 'native-build-offline-banner');
  register('button', 'btn-native-open-pairing');

  const backendSelector = register('div', 'native-backend-selector');
  const backendButtons = new Map<string, StubElement>();
  for (const key of ['auto', 'local', 'xenoci', 'remote']) {
    const btn = new StubElement('button', '', { backend: key });
    const dot = new StubElement('span', '', { available: 'false' });
    dot.classes.add('backend-cap-dot');
    btn.appendChild(dot);
    backendSelector.appendChild(btn);
    backendButtons.set(key, btn);
  }

  register('p', 'native-backend-capability-note');
  const remoteFields = register('div', 'native-remote-fields');
  remoteFields.hidden = true;
  register('input', 'native-remote-url');
  register('input', 'native-remote-token');
  register('select', 'native-remote-profile-select');
  register('button', 'btn-native-remote-save');
  register('button', 'btn-native-remote-delete');
  register('button', 'btn-native-remote-test');
  const remoteTestStatus = register('span', 'native-remote-test-status');
  remoteTestStatus.hidden = true;
  register('input', 'native-remote-job-id');
  const btnRemoteAttach = register('button', 'btn-native-remote-attach');
  btnRemoteAttach.disabled = true;
  register('button', 'btn-native-recheck');

  register('button', 'btn-native-build-run');
  register('button', 'btn-native-build-cancel');
  register('span', 'native-build-timer');
  const setupCard = register('section', 'native-build-setup-card');
  setupCard.hidden = true;

  // Add `.daemon-cmd-hint` blocks with 1-click copy buttons
  const hint1 = new StubElement('div', 'hint-xenoci');
  hint1.classes.add('daemon-cmd-hint');
  const code1 = new StubElement('code');
  code1.textContent = '$ npm i -g @xenoci/box';
  const copyBtn1 = new StubElement('button', 'btn-copy-xenoci');
  copyBtn1.classes.add('btn-copy-cmd');
  copyBtn1.textContent = 'Copy';
  hint1.appendChild(code1);
  hint1.appendChild(copyBtn1);
  setupCard.appendChild(hint1);
  byId.set('btn-copy-xenoci', copyBtn1);

  const hint2 = new StubElement('div', 'hint-worker', { copyCmd: '$ openpeach worker --port 7777' });
  hint2.classes.add('daemon-cmd-hint');
  const copyBtn2 = new StubElement('button', 'btn-copy-worker');
  copyBtn2.textContent = 'Copy';
  hint2.appendChild(copyBtn2);
  setupCard.appendChild(hint2);
  byId.set('btn-copy-worker', copyBtn2);

  const stepper = register('div', 'native-build-stepper');
  for (const step of NATIVE_BUILD_STEPS) {
    stepper.appendChild(new StubElement('div', '', { step, status: 'pending' }));
  }

  const summary = register('section', 'native-build-summary');
  summary.hidden = true;
  register('span', 'native-build-summary-status');
  register('span', 'native-build-summary-meta');
  const errorExcerpt = register('pre', 'native-build-error-excerpt');
  errorExcerpt.hidden = true;

  const screenshotWrap = register('section', 'native-build-screenshot-wrap');
  screenshotWrap.hidden = true;
  register('img', 'native-build-screenshot');
  register('pre', 'native-build-log');

  const docListeners = new Map<string, Set<EventListener>>();
  const doc = {
    getElementById(id: string) {
      return byId.get(id) ?? null;
    },
    createElement(tag: string) {
      return new StubElement(tag);
    },
    querySelectorAll(selector: string) {
      return root.querySelectorAll(selector);
    },
    addEventListener(type: string, handler: EventListener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(handler);
    },
    removeEventListener(type: string, handler: EventListener) {
      docListeners.get(type)?.delete(handler);
    },
    dispatchEvent(type: string, event: Partial<Event> = {}) {
      const handlers = docListeners.get(type);
      if (!handlers) return;
      for (const fn of handlers) fn(event as Event);
    },
  };

  return { doc: doc as unknown as Document, byId, backendButtons };
}

describe('Wave 2 Task 5 — DaemonClient Refresh, Remote Test & Profile CRUD', () => {
  test('refreshHealth hits /api/daemon/health?refresh=1 and handles unauthorized & offline failures gracefully', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    let mode: 'ok' | 'unauth' | 'network' = 'ok';

    const fetchImpl: DaemonFetchLike = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('Authorization') });

      if (mode === 'network') {
        throw new Error('ECONNREFUSED');
      }
      if (mode === 'unauth') {
        return new Response(JSON.stringify({ error: 'Invalid daemon token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify(
          makeHealth({
            platform: 'linux',
            capabilities: {
              localXcode: false,
              xenociBox: true,
              remoteWorkerConfigured: true,
              xenociAuthHint: 'env-token',
            },
          })
        ),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const client = new DaemonClient({ env: makeEnv(), fetchImpl });

    // Happy path
    const health = await client.refreshHealth();
    expect(health?.platform).toBe('linux');
    expect(health?.capabilities.xenociAuthHint).toBe('env-token');
    expect(calls[0]?.url).toBe(`http://127.0.0.1:4791${DAEMON_ROUTES.HEALTH}?refresh=1`);
    expect(calls[0]?.auth).toBe('Bearer op_daemon_tok_1234567890');
    expect(client.getState().status).toBe('connected');

    // 401 unauthorized (must not throw)
    mode = 'unauth';
    const unauthRes = await client.refreshHealth();
    expect(unauthRes).toBeNull();
    expect(client.getState().status).toBe('unauthorized');

    // Network failure (must not throw)
    mode = 'network';
    const netRes = await client.refreshHealth();
    expect(netRes).toBeNull();
    expect(client.getState().status).toBe('offline');
    expect(client.getState().error).toContain('ECONNREFUSED');
  });

  test('testRemoteWorker, listRemoteProfiles, saveRemoteProfile, and deleteRemoteProfile follow frozen daemon routes', async () => {
    const requests: Array<{ method: string; url: string; body?: unknown; auth: string | null }> = [];
    const savedProfile: DaemonRemoteProfileSummary = {
      id: 'mac studio/1',
      name: 'Mac Studio M2',
      url: 'https://mac.tailnet.ts.net:7777',
      hasToken: true,
      updatedAt: '2026-12-19T10:00:00.000Z',
    };

    const fetchImpl: DaemonFetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, url, body, auth: headers.get('Authorization') });

      if (url.endsWith(DAEMON_ROUTES.REMOTE_TEST) && method === 'POST') {
        const res: DaemonRemoteTestResponse = {
          ok: true,
          statusCode: 200,
          protocolVersion: 1,
          platform: 'darwin',
          latencyMs: 42,
        };
        return new Response(JSON.stringify(res), { status: 200 });
      }
      if (url.endsWith(DAEMON_ROUTES.REMOTE_PROFILES) && method === 'GET') {
        return new Response(JSON.stringify({ profiles: [savedProfile] }), { status: 200 });
      }
      if (url.endsWith(DAEMON_ROUTES.REMOTE_PROFILES) && method === 'POST') {
        return new Response(JSON.stringify(savedProfile), { status: 200 });
      }
      if (url.includes(`${DAEMON_ROUTES.REMOTE_PROFILES}/`) && method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    };

    const client = new DaemonClient({ env: makeEnv(), fetchImpl });

    const testRes = await client.testRemoteWorker({
      remoteUrl: 'https://mac.tailnet.ts.net:7777',
      remoteToken: 'wk_secret_abc',
      profileId: 'mac studio/1',
    });
    expect(testRes.ok).toBe(true);
    expect(testRes.protocolVersion).toBe(1);

    const listRes = await client.listRemoteProfiles();
    expect(listRes.profiles).toHaveLength(1);
    expect(listRes.profiles[0]?.id).toBe('mac studio/1');

    const upsertRes = await client.saveRemoteProfile({
      name: 'Mac Studio M2',
      url: 'https://mac.tailnet.ts.net:7777',
      token: 'wk_secret_abc',
    });
    expect(upsertRes.hasToken).toBe(true);

    await client.deleteRemoteProfile('mac studio/1');

    expect(requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      `POST ${DAEMON_ROUTES.REMOTE_TEST}`,
      `GET ${DAEMON_ROUTES.REMOTE_PROFILES}`,
      `POST ${DAEMON_ROUTES.REMOTE_PROFILES}`,
      `DELETE ${DAEMON_ROUTES.REMOTE_PROFILES}/mac%20studio%2F1`,
    ]);
    for (const r of requests) {
      expect(r.auth).toBe('Bearer op_daemon_tok_1234567890');
    }
  });
});

describe('Wave 2 Task 5 — DirectWorkerClient & sessionStorage-Only Security', () => {
  test('zero localStorage usage in daemon-client.ts and native-build-controller.ts source code', () => {
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const daemonCode = stripComments(fs.readFileSync(DAEMON_CLIENT_SRC_PATH, 'utf8'));
    const controllerCode = stripComments(fs.readFileSync(CONTROLLER_SRC_PATH, 'utf8'));

    expect(daemonCode).not.toMatch(/\blocalStorage\b/);
    expect(controllerCode).not.toMatch(/\blocalStorage\b/);
  });

  test('sessionStorage helpers persist, restore, normalize URLs, and clear credentials without exposing raw token in public state', () => {
    const sessionStorage = createMockStorage();
    const env: DaemonBrowserEnv = { sessionStorage };

    expect(loadDirectWorkerSession(env)).toBeNull();
    expect(normalizeDirectWorkerBaseUrl('  mac.local:7777///  ')).toBe('http://mac.local:7777');
    expect(normalizeDirectWorkerBaseUrl('https://mac.ts.net/api/')).toBe('https://mac.ts.net/api');
    expect(() => normalizeDirectWorkerBaseUrl('')).toThrow();
    expect(() => normalizeDirectWorkerBaseUrl('ftp://mac.local')).toThrow();

    const saved = saveDirectWorkerSession('https://mac.ts.net:8443/', '  wk_super_secret_42  ', env);
    expect(saved).toEqual({
      baseUrl: 'https://mac.ts.net:8443',
      token: 'wk_super_secret_42',
    });
    expect(sessionStorage.store.get(DIRECT_WORKER_STORAGE_KEYS.BASE_URL)).toBe(
      'https://mac.ts.net:8443'
    );
    expect(sessionStorage.store.get(DIRECT_WORKER_STORAGE_KEYS.TOKEN)).toBe('wk_super_secret_42');

    // Auto-restore in DirectWorkerClient
    const client = new DirectWorkerClient({ env });
    const state = client.getState();
    expect(state).toEqual({ baseUrl: 'https://mac.ts.net:8443', hasToken: true });
    expect(JSON.stringify(state)).not.toContain('wk_super_secret_42');

    clearDirectWorkerSession(env);
    expect(loadDirectWorkerSession(env)).toBeNull();
    expect(sessionStorage.store.size).toBe(0);
  });

  test('checkHealth uses authenticated /v1/health (never /healthz), returns metadata on 200, and sanitizes tokens on errors', async () => {
    const secretToken = 'wk_top_secret_token_998877';
    const seenUrls: string[] = [];
    const seenAuth: Array<string | null> = [];
    let scenario: 'ok' | 'unauth-leak' | 'network-leak' = 'ok';

    const fetchImpl: DaemonFetchLike = async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      seenAuth.push(new Headers(init?.headers).get('Authorization'));

      if (scenario === 'ok') {
        return new Response(
          JSON.stringify({ ok: true, protocolVersion: 1, platform: 'darwin' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (scenario === 'unauth-leak') {
        return new Response(
          JSON.stringify({
            error: `Rejected token ${secretToken} in header Bearer ${secretToken}`,
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Fetch failed with Authorization: Bearer ${secretToken} (${secretToken})`);
    };

    const storage = createMockStorage();
    const client = new DirectWorkerClient({
      baseUrl: 'https://worker.example.com/',
      token: secretToken,
      env: { sessionStorage: storage },
      fetchImpl,
      restoreFromSession: false,
    });

    // Happy path
    const okRes = await client.checkHealth();
    expect(okRes.ok).toBe(true);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.protocolVersion).toBe(1);
    expect(okRes.platform).toBe('darwin');
    expect(seenUrls[0]).toBe('https://worker.example.com/v1/health');
    expect(seenUrls[0]).not.toContain('/healthz');
    expect(seenAuth[0]).toBe(`Bearer ${secretToken}`);

    // 401 with leaked token in error body -> sanitized
    scenario = 'unauth-leak';
    const unauthRes = await client.checkHealth();
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.error).toBeDefined();
    expect(unauthRes.error).not.toContain(secretToken);
    expect(unauthRes.error).toContain('[REDACTED]');

    // Network throw with leaked token -> sanitized
    scenario = 'network-leak';
    const netRes = await client.checkHealth();
    expect(netRes.ok).toBe(false);
    expect(netRes.error).toBeDefined();
    expect(netRes.error).not.toContain(secretToken);
    expect(netRes.error).toContain('[REDACTED]');

    // Missing config returns clean error without throwing
    const unconfigured = new DirectWorkerClient({
      env: { sessionStorage: createMockStorage() },
      restoreFromSession: false,
      fetchImpl,
    });
    const noUrl = await unconfigured.checkHealth();
    expect(noUrl.ok).toBe(false);
    expect(noUrl.error).toContain('URL');

    unconfigured.configure('https://worker.example.com', '', { persist: false });
    const noTok = await unconfigured.checkHealth();
    expect(noTok.ok).toBe(false);
    expect(noTok.error).toContain('token');
  });

  test('getJobStatus, streamJob, and getArtifactUrl authenticate, stream NDJSON, encode paths, and sanitize errors', async () => {
    const secretToken = 'wk_stream_secret_5544';
    const report = {
      passed: true,
      mode: 'remote',
      totalDurationMs: 1200,
      artifacts: { 'screen.png': 'screen.png' },
    } as unknown as NativeVerifyReport;

    let failStatus = false;
    let failStream = false;

    const fetchImpl: DaemonFetchLike = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('Authorization');
      expect(auth).toBe(`Bearer ${secretToken}`);

      if (url.endsWith('/stream')) {
        if (failStream) {
          return new Response(
            JSON.stringify({ error: `Stream denied for Bearer ${secretToken}` }),
            { status: 403 }
          );
        }
        const ev1: NativeVerifyProgressEvent = {
          type: 'phase',
          phase: 'build',
          message: 'Compiling Swift targets',
          timestampMs: 100,
        };
        const ev2: NativeVerifyProgressEvent = {
          type: 'complete',
          message: 'Done',
          timestampMs: 200,
          report,
        };
        return new Response(
          createNdjsonStream([`${JSON.stringify(ev1)}\n`, `${JSON.stringify(ev2)}\n`]),
          { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }
        );
      }

      if (failStatus) {
        return new Response(
          JSON.stringify({ error: `Status failed for ${secretToken}`, code: 'AUTH_ERR' }),
          { status: 401 }
        );
      }
      return new Response(JSON.stringify({ jobId: 'job/42', status: 'running' }), {
        status: 200,
      });
    };

    const client = new DirectWorkerClient({
      baseUrl: 'https://worker.ts.net:7777',
      token: secretToken,
      env: { sessionStorage: createMockStorage() },
      fetchImpl,
      restoreFromSession: false,
    });

    // getArtifactUrl
    expect(client.getArtifactUrl('job/42', 'final screen.png')).toBe(
      'https://worker.ts.net:7777/v1/jobs/job%2F42/artifacts/final%20screen.png'
    );

    // getJobStatus happy path
    const status = await client.getJobStatus<{ jobId: string; status: string }>('job/42');
    expect(status).toEqual({ jobId: 'job/42', status: 'running' });

    // streamJob happy path
    const received: NativeVerifyProgressEvent[] = [];
    const finalReport = await client.streamJob('job/42', (ev) => received.push(ev));
    expect(received).toHaveLength(2);
    expect(received[0]?.phase).toBe('build');
    expect(finalReport?.passed).toBe(true);

    // getJobStatus failure -> sanitized error without token leak
    failStatus = true;
    let statusErr: unknown;
    try {
      await client.getJobStatus('job/42');
    } catch (e) {
      statusErr = e;
    }
    expect(statusErr).toBeInstanceOf(DaemonRequestError);
    expect((statusErr as DaemonRequestError).message).not.toContain(secretToken);
    expect((statusErr as DaemonRequestError).message).toContain('[REDACTED]');

    // streamJob failure -> sanitized error without token leak
    failStream = true;
    let streamErr: unknown;
    try {
      await client.streamJob('job/42', () => {});
    } catch (e) {
      streamErr = e;
    }
    expect(streamErr).toBeInstanceOf(DaemonRequestError);
    expect((streamErr as DaemonRequestError).message).not.toContain(secretToken);
    expect((streamErr as DaemonRequestError).message).toContain('[REDACTED]');

    // sanitizeTokenFromText direct check
    expect(sanitizeTokenFromText(`Error with Bearer ${secretToken} and ${secretToken}`, secretToken)).toBe(
      'Error with Bearer [REDACTED] and [REDACTED]'
    );
  });
});

describe('Wave 2 Task 5 — resolveEffectiveBackendPreview & xenociAuthHint', () => {
  test('surfaces xenociAuthHint for env-token, cli-installed, and missing states', () => {
    const envTokenHealth = makeHealth({
      platform: 'linux',
      capabilities: {
        localXcode: false,
        xenociBox: true,
        remoteWorkerConfigured: false,
        xenociAuthHint: 'env-token',
      },
    });
    const p1 = resolveEffectiveBackendPreview('xenoci', envTokenHealth, '');
    expect(p1.resolved).toBe('xenoci');
    expect(p1.xenociAuthHint).toBe('env-token');
    expect(p1.reason).toContain('API token detected');

    const p1Auto = resolveEffectiveBackendPreview('auto', envTokenHealth, '');
    expect(p1Auto.resolved).toBe('xenoci');
    expect(p1Auto.xenociAuthHint).toBe('env-token');
    expect(p1Auto.reason).toContain('API token ready');

    const cliInstalledHealth = makeHealth({
      platform: 'linux',
      capabilities: {
        localXcode: false,
        xenociBox: true,
        remoteWorkerConfigured: false,
        xenociAuthHint: 'cli-installed',
      },
    });
    const p2 = resolveEffectiveBackendPreview('xenoci', cliInstalledHealth, '');
    expect(p2.resolved).toBe('xenoci');
    expect(p2.xenociAuthHint).toBe('cli-installed');
    expect(p2.reason).toContain('box login');

    const p2Auto = resolveEffectiveBackendPreview('auto', cliInstalledHealth, '');
    expect(p2Auto.resolved).toBe('xenoci');
    expect(p2Auto.xenociAuthHint).toBe('cli-installed');
    expect(p2Auto.reason).toContain('CLI installed');

    const missingHealth = makeHealth({
      platform: 'win32',
      capabilities: {
        localXcode: false,
        xenociBox: false,
        remoteWorkerConfigured: false,
        xenociAuthHint: 'missing',
      },
    });
    const p3 = resolveEffectiveBackendPreview('xenoci', missingHealth, '');
    expect(p3.resolved).toBeNull();
    expect(p3.needsSetup).toBe(true);
    expect(p3.xenociAuthHint).toBe('missing');
    expect(p3.reason).toContain('missing');

    const p3Auto = resolveEffectiveBackendPreview('auto', missingHealth, '');
    expect(p3Auto.resolved).toBeNull();
    expect(p3Auto.needsSetup).toBe(true);
    expect(p3Auto.xenociAuthHint).toBe('missing');
    expect(p3Auto.reason).toContain('missing');
  });
});

describe('Wave 2 Task 5 — OS-Aware Local Backend Hiding, Profiles, Connection Tester, Recheck & Copy', () => {
  test('hides [data-backend="local"] via hidden=true on non-macOS hosts and auto-resets local -> auto', async () => {
    let currentPlatform = 'darwin';
    const fetchImpl: DaemonFetchLike = async (input) => {
      const url = String(input);
      if (url.includes(DAEMON_ROUTES.HEALTH)) {
        return new Response(
          JSON.stringify(
            makeHealth({
              platform: currentPlatform,
              capabilities: {
                localXcode: currentPlatform === 'darwin',
                xenociBox: true,
                remoteWorkerConfigured: false,
              },
            })
          ),
          { status: 200 }
        );
      }
      if (url.includes(DAEMON_ROUTES.PROJECTS)) {
        return new Response(JSON.stringify({ activeProjectId: 'proj-alpha', projects: [] }), {
          status: 200,
        });
      }
      if (url.includes(DAEMON_ROUTES.REMOTE_PROFILES)) {
        return new Response(JSON.stringify({ profiles: [] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };

    const daemonClient = new DaemonClient({ env: makeEnv(), fetchImpl });
    const { doc, backendButtons } = createFullStudioStubDocument();
    const studio = mountNativeBuildStudio({
      doc,
      daemonClient,
      autoConnect: false,
    });

    // Connect as macOS first: local backend visible and selectable
    await daemonClient.connect();
    studio.controller.setBackend('local');
    expect(studio.controller.getState().hideLocalBackend).toBe(false);
    expect(studio.controller.getState().selectedBackend).toBe('local');
    expect(backendButtons.get('local')!.hidden).toBe(false);

    // Switch host platform to Linux -> recheckCapabilities hides local & auto-resets local -> auto
    currentPlatform = 'linux';
    await studio.controller.recheckCapabilities();
    expect(studio.controller.getState().hideLocalBackend).toBe(true);
    expect(studio.controller.getState().selectedBackend).toBe('auto');
    expect(backendButtons.get('local')!.hidden).toBe(true);

    // Attempting to select 'local' while hideLocalBackend is true auto-resets to 'auto'
    studio.controller.setBackend('local');
    expect(studio.controller.getState().selectedBackend).toBe('auto');

    // Same on Windows ('win32')
    currentPlatform = 'win32';
    await studio.controller.recheckCapabilities();
    expect(studio.controller.getState().hideLocalBackend).toBe(true);
    expect(backendButtons.get('local')!.hidden).toBe(true);

    studio.dispose();
  });

  test('manages daemon remote profiles, sends remoteProfileId in runBuild, and tests remote connections with sanitized errors', async () => {
    const secretToken = 'wk_profile_secret_888';
    let profiles: DaemonRemoteProfileSummary[] = [
      {
        id: 'prof-mac-1',
        name: 'Office Mac mini',
        url: 'https://office-mac.ts.net:7777',
        hasToken: true,
        updatedAt: '2026-12-19T10:00:00.000Z',
      },
    ];
    const captured: { lastVerifyStartBody: Record<string, unknown> | null } = {
      lastVerifyStartBody: null,
    };
    let testMode: 'ok' | 'fail-leak' = 'ok';

    const fetchImpl: DaemonFetchLike = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;

      if (url.includes(DAEMON_ROUTES.HEALTH)) {
        return new Response(
          JSON.stringify(
            makeHealth({
              platform: 'linux',
              capabilities: {
                localXcode: false,
                xenociBox: false,
                remoteWorkerConfigured: true,
              },
            })
          ),
          { status: 200 }
        );
      }
      if (url.includes(DAEMON_ROUTES.PROJECTS)) {
        return new Response(
          JSON.stringify({
            activeProjectId: 'proj-alpha',
            projects: [
              {
                id: 'proj-alpha',
                name: 'Alpha',
                rootPath: '/tmp/alpha',
                framework: 'swiftui',
                lastOpenedAt: '2026-12-19T09:00:00.000Z',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith(DAEMON_ROUTES.REMOTE_PROFILES) && method === 'GET') {
        return new Response(JSON.stringify({ profiles }), { status: 200 });
      }
      if (url.endsWith(DAEMON_ROUTES.REMOTE_PROFILES) && method === 'POST') {
        const created: DaemonRemoteProfileSummary = {
          id: (body?.id as string) || 'prof-mac-2',
          name: String(body?.name ?? 'Saved Worker'),
          url: String(body?.url ?? ''),
          hasToken: Boolean(body?.token),
          updatedAt: '2026-12-19T10:30:00.000Z',
        };
        profiles = profiles.filter((p) => p.id !== created.id).concat(created);
        return new Response(JSON.stringify(created), { status: 200 });
      }
      if (url.includes(`${DAEMON_ROUTES.REMOTE_PROFILES}/`) && method === 'DELETE') {
        const id = decodeURIComponent(url.split('/').pop() ?? '');
        profiles = profiles.filter((p) => p.id !== id);
        return new Response(null, { status: 204 });
      }
      if (url.endsWith(DAEMON_ROUTES.REMOTE_TEST) && method === 'POST') {
        if (testMode === 'fail-leak') {
          return new Response(
            JSON.stringify({
              ok: false,
              statusCode: 401,
              latencyMs: 12,
              error: `Bad auth Bearer ${secretToken} (${secretToken})`,
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            statusCode: 200,
            protocolVersion: 1,
            platform: 'darwin',
            latencyMs: 31,
          }),
          { status: 200 }
        );
      }
      if (url.endsWith(DAEMON_ROUTES.NATIVE_VERIFY) && method === 'POST') {
        captured.lastVerifyStartBody = body ?? null;
        return new Response(
          JSON.stringify({ jobId: 'job-99', resolvedBackend: 'remote' }),
          { status: 200 }
        );
      }
      if (url.endsWith('/stream')) {
        const doneEv: NativeVerifyProgressEvent = {
          type: 'complete',
          message: 'Build passed',
          timestampMs: 500,
          report: {
            passed: true,
            mode: 'remote',
            totalDurationMs: 500,
            artifacts: {},
          } as unknown as NativeVerifyReport,
        };
        return new Response(createNdjsonStream([`${JSON.stringify(doneEv)}\n`]), {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson' },
        });
      }
      return new Response('{}', { status: 200 });
    };

    const daemonClient = new DaemonClient({ env: makeEnv(), fetchImpl });
    const { doc, byId } = createFullStudioStubDocument();
    const studio = mountNativeBuildStudio({ doc, daemonClient, autoConnect: false });

    await daemonClient.connect();
    await studio.controller.loadRemoteProfiles();
    studio.controller.setBackend('remote');

    // Profile switcher populated
    const selectEl = byId.get('native-remote-profile-select')!;
    expect(selectEl.options.length).toBe(2);
    expect(selectEl.options[1]?.value).toBe('prof-mac-1');
    expect(selectEl.options[1]?.textContent).toBe('Office Mac mini (saved)');

    // Select saved profile
    studio.controller.selectProfile('prof-mac-1');
    expect(studio.controller.getState().selectedProfileId).toBe('prof-mac-1');
    expect(studio.controller.getState().remoteUrl).toBe('https://office-mac.ts.net:7777');

    // Test remote connection (happy path)
    const testOk = await studio.controller.testRemoteConnection();
    expect(testOk.ok).toBe(true);
    expect(studio.controller.getState().remoteTestStatus).toBe('ok');
    expect(studio.controller.getState().remoteTestMessage).toBe('Connected · v1 · darwin · 31ms');
    expect(byId.get('native-remote-test-status')!.textContent).toBe('Connected · v1 · darwin · 31ms');
    expect(byId.get('native-remote-test-status')!.hidden).toBe(false);

    // Run build -> verifies remoteProfileId is sent to daemon
    await studio.controller.runBuild();
    expect(captured.lastVerifyStartBody).not.toBeNull();
    expect(captured.lastVerifyStartBody?.remoteProfileId).toBe('prof-mac-1');
    expect(studio.controller.getState().runStatus).toBe('passed');

    // Test remote connection failure with leaked token -> sanitized in state and DOM
    studio.controller.setRemoteConfig('https://office-mac.ts.net:7777', secretToken);
    testMode = 'fail-leak';
    const testFail = await studio.controller.testRemoteConnection();
    expect(testFail.ok).toBe(false);
    expect(studio.controller.getState().remoteTestStatus).toBe('error');
    expect(testFail.error).not.toContain(secretToken);
    expect(byId.get('native-remote-test-status')!.textContent).not.toContain(secretToken);
    expect(byId.get('native-remote-test-status')!.textContent).toContain('[REDACTED]');

    // Save new profile
    studio.controller.selectProfile(null);
    studio.controller.setRemoteConfig('https://studio-mac.ts.net:7777', secretToken);
    const saved = await studio.controller.saveProfile({ name: 'Studio Mac' });
    expect(saved?.id).toBe('prof-mac-2');
    expect(studio.controller.getState().profiles).toHaveLength(2);
    expect(studio.controller.getState().selectedProfileId).toBe('prof-mac-2');

    // Delete profile
    const deleted = await studio.controller.deleteProfile('prof-mac-2');
    expect(deleted).toBe(true);
    expect(studio.controller.getState().profiles).toHaveLength(1);
    expect(studio.controller.getState().selectedProfileId).toBeNull();

    // Disconnect clears profiles
    daemonClient.disconnect();
    expect(studio.controller.getState().profiles).toEqual([]);
    expect(studio.controller.getState().selectedProfileId).toBeNull();

    studio.dispose();
  });

  test('offline testRemoteConnection falls back to DirectWorkerClient using sessionStorage and sanitizes errors', async () => {
    const secretToken = 'wk_offline_secret_777';
    const sessionStorage = createMockStorage();
    let shouldFail = false;

    const directFetch: DaemonFetchLike = async (input, init) => {
      expect(String(input)).toBe('https://direct-mac.ts.net:7777/v1/health');
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${secretToken}`);
      if (shouldFail) {
        return new Response(
          JSON.stringify({ error: `Invalid token ${secretToken}` }),
          { status: 401 }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, protocolVersion: 1, platform: 'darwin' }),
        { status: 200 }
      );
    };

    const offlineDaemon = new DaemonClient({
      env: { sessionStorage: createMockStorage() },
      fetchImpl: async () => new Response('', { status: 500 }),
    });
    const directWorker = new DirectWorkerClient({
      env: { sessionStorage },
      fetchImpl: directFetch,
      restoreFromSession: false,
    });
    const controller = new NativeBuildController(offlineDaemon, directWorker);

    controller.setBackend('remote');
    controller.setRemoteConfig('https://direct-mac.ts.net:7777', secretToken);

    const okRes = await controller.testRemoteConnection();
    expect(okRes.ok).toBe(true);
    expect(controller.getState().remoteTestStatus).toBe('ok');
    expect(controller.getState().remoteTestMessage).toContain('Connected · v1 · darwin');
    expect(sessionStorage.store.get(DIRECT_WORKER_STORAGE_KEYS.BASE_URL)).toBe(
      'https://direct-mac.ts.net:7777'
    );
    expect(sessionStorage.store.get(DIRECT_WORKER_STORAGE_KEYS.TOKEN)).toBe(secretToken);

    shouldFail = true;
    const failRes = await controller.testRemoteConnection();
    expect(failRes.ok).toBe(false);
    expect(controller.getState().remoteTestStatus).toBe('error');
    expect(failRes.error).not.toContain(secretToken);
    expect(controller.getState().remoteTestMessage).not.toContain(secretToken);
    expect(controller.getState().remoteTestMessage).toContain('[REDACTED]');

    // Also verify formatRemoteTestStatusMessage helper directly
    expect(
      formatRemoteTestStatusMessage(
        { ok: false, statusCode: 403, latencyMs: 5, error: `Denied Bearer ${secretToken}` },
        secretToken
      )
    ).toBe('Denied Bearer [REDACTED]');
  });

  test('1-click copy helper strips leading "$ " prompt, writes to clipboard, updates button state, and degrades gracefully', async () => {
    expect(extractCommandText('  $ npm i -g @xenoci/box  ')).toBe('npm i -g @xenoci/box');
    expect(extractCommandText('openpeach worker --port 7777')).toBe('openpeach worker --port 7777');

    // Graceful failure when clipboard unavailable or rejects
    expect(await copyTextToClipboard('abc', {})).toBe(false);
    expect(
      await copyTextToClipboard('abc', {
        writeText: async () => {
          throw new Error('Permission denied');
        },
      })
    ).toBe(false);

    const copiedTexts: string[] = [];
    const { doc, byId } = createFullStudioStubDocument();
    const daemonClient = new DaemonClient({
      env: { sessionStorage: createMockStorage() },
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });
    const studio = mountNativeBuildStudio({
      doc,
      daemonClient,
      autoConnect: false,
      clipboard: {
        async writeText(text: string) {
          copiedTexts.push(text);
        },
      },
    });

    const btn1 = byId.get('btn-copy-xenoci')!;
    btn1.dispatchEvent('click');
    await Promise.resolve();
    await Promise.resolve();

    expect(copiedTexts[0]).toBe('npm i -g @xenoci/box');
    expect(btn1.dataset.copied).toBe('true');
    expect(btn1.textContent).toBe('Copied');

    const btn2 = byId.get('btn-copy-worker')!;
    btn2.dispatchEvent('click');
    await Promise.resolve();
    await Promise.resolve();

    expect(copiedTexts[1]).toBe('openpeach worker --port 7777');
    expect(btn2.dataset.copied).toBe('true');
    expect(btn2.textContent).toBe('Copied');

    studio.dispose();
  });

  test('Direct BYO Worker Job ID attach streams NDJSON, loads screenshot artifact, sanitizes token, and wires DOM controls', async () => {
    // 1. Verify index.html declares the attach DOM controls
    const indexHtml = fs.readFileSync(
      path.join(REPO_ROOT, 'packages/web/public/index.html'),
      'utf8'
    );
    expect(indexHtml).toContain('id="native-remote-job-id"');
    expect(indexHtml).toContain('id="btn-native-remote-attach"');

    // 2. Wire mounted studio with offline daemon + DirectWorkerClient mock
    const secretToken = 'op_direct_attach_secret_xyz987';
    const sessionStorage = createMockStorage();
    const calls: string[] = [];

    const directFetch: DaemonFetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url.endsWith('/v1/jobs/job_attach_1')) {
        return new Response(
          JSON.stringify({
            jobId: 'job_attach_1',
            status: 'running',
            artifacts: ['boot-screen.png'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/jobs/job_attach_1/stream')) {
        const lines = [
          `${JSON.stringify({ type: 'phase', phase: 'build', message: 'Compiling on remote Mac' })}\n`,
          `${JSON.stringify({ type: 'artifact', phase: 'capture', artifactName: 'boot-screen.png', message: 'Captured boot-screen.png' })}\n`,
          `${JSON.stringify({
            type: 'complete',
            phase: 'complete',
            message: 'Verification complete',
            report: {
              passed: true,
              executionMode: 'remote',
              totalDurationMs: 1234,
              device: { name: 'iPhone 17 Pro' },
              artifacts: { 'boot-screen.png': 'boot-screen.png' },
            },
          })}\n`,
        ];
        return new Response(createNdjsonStream(lines), {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson' },
        });
      }
      if (url.endsWith('/v1/jobs/job_attach_1/artifacts/boot-screen.png')) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response(JSON.stringify({ error: `Unauthorized ${secretToken}` }), {
        status: 401,
      });
    };

    const { doc, byId } = createFullStudioStubDocument();
    const offlineDaemon = new DaemonClient({
      env: { sessionStorage: createMockStorage() },
      fetchImpl: async () => new Response('', { status: 500 }),
    });
    const directWorker = new DirectWorkerClient({
      env: { sessionStorage },
      fetchImpl: directFetch,
      restoreFromSession: false,
    });

    const studio = mountNativeBuildStudio({
      doc,
      daemonClient: offlineDaemon,
      directWorkerClient: directWorker,
      autoConnect: false,
    });

    const remoteUrlInput = byId.get('native-remote-url')!;
    const remoteTokenInput = byId.get('native-remote-token')!;
    const remoteJobIdInput = byId.get('native-remote-job-id')!;
    const btnRemoteAttach = byId.get('btn-native-remote-attach')!;

    expect(btnRemoteAttach.disabled).toBe(true);

    studio.controller.setBackend('remote');
    remoteUrlInput.value = 'https://mac-mini.ts.net:7777';
    remoteTokenInput.value = secretToken;
    remoteUrlInput.dispatchEvent('input');
    expect(btnRemoteAttach.disabled).toBe(true);

    remoteJobIdInput.value = 'job_attach_1';
    remoteJobIdInput.dispatchEvent('input');
    expect(btnRemoteAttach.disabled).toBe(false);

    // Trigger attach via button click
    btnRemoteAttach.dispatchEvent('click');
    await new Promise((r) => setTimeout(r, 30));

    const st = studio.controller.getState();
    expect(st.runStatus).toBe('passed');
    expect(st.report?.passed).toBe(true);
    expect(st.activeJobId).toBe('job_attach_1');
    expect(st.logs.some((l) => l.message.includes('Compiling on remote Mac'))).toBe(true);
    expect(calls.some((u) => u.endsWith('/v1/jobs/job_attach_1'))).toBe(true);
    expect(calls.some((u) => u.endsWith('/v1/jobs/job_attach_1/stream'))).toBe(true);
    expect(calls.some((u) => u.endsWith('/v1/jobs/job_attach_1/artifacts/boot-screen.png'))).toBe(true);
    expect(st.screenshotUrl).toBeTruthy();

    // Verify error sanitization never leaks direct worker token
    await studio.controller.attachDirectWorkerJob('job_unauthorized');
    const errState = studio.controller.getState();
    expect(errState.runStatus).toBe('failed');
    expect(errState.errorExcerpt).toBeTruthy();
    expect(errState.errorExcerpt!).not.toContain(secretToken);

    studio.dispose();
  });

  test('Direct BYO Worker attach fails explicitly on premature EOF without report and revokes prior blob URLs', async () => {
    const revoked: string[] = [];
    const origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
      if (typeof origRevoke === 'function') origRevoke(url);
    };

    try {
      const directFetch: DaemonFetchLike = async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/v1/jobs/job_eof')) {
          return new Response(JSON.stringify({ jobId: 'job_eof', status: 'running' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/v1/jobs/job_eof/stream')) {
          return new Response(
            createNdjsonStream([
              `${JSON.stringify({ type: 'artifact', phase: 'capture', artifactName: 'shot.png', message: 'shot' })}\n`,
            ]),
            { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }
          );
        }
        if (url.endsWith('/v1/jobs/job_eof/artifacts/shot.png')) {
          return new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          });
        }
        return new Response('Not Found', { status: 404 });
      };

      const offlineDaemon = new DaemonClient({
        env: { sessionStorage: createMockStorage() },
        fetchImpl: async () => new Response('', { status: 500 }),
      });
      const directWorker = new DirectWorkerClient({
        env: { sessionStorage: createMockStorage() },
        fetchImpl: directFetch,
        restoreFromSession: false,
      });
      const controller = new NativeBuildController(offlineDaemon, directWorker);
      controller.setBackend('remote');
      controller.setRemoteConfig('https://mac-mini.ts.net:7777', 'tok_eof');

      await controller.attachDirectWorkerJob('job_eof');
      await new Promise((r) => setTimeout(r, 20));

      const st = controller.getState();
      expect(st.runStatus).toBe('failed');
      expect(st.errorExcerpt).toBe('Remote worker stream ended without a verification report.');
      const createdBlob = st.screenshotUrl;
      expect(createdBlob?.startsWith('blob:')).toBe(true);

      controller.dispose();
      expect(revoked).toContain(createdBlob!);
    } finally {
      URL.revokeObjectURL = origRevoke;
    }
  });

  test('DirectWorkerClient.fetchArtifactBlobUrl normalizes and validates MIME in data: URL fallback when createObjectURL is unavailable', async () => {
    const origCreate = URL.createObjectURL;
    (URL as unknown as { createObjectURL?: unknown }).createObjectURL = undefined;
    try {
      let headerMime = 'IMAGE/PNG; charset=utf-8';
      const client = new DirectWorkerClient({
        env: { sessionStorage: createMockStorage() },
        restoreFromSession: false,
        fetchImpl: async () =>
          new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { 'Content-Type': headerMime },
          }),
      });
      client.configure('https://mac-mini.ts.net:7777', 'tok_mime');

      const canonical = await client.fetchArtifactBlobUrl('job_1', 'shot.png');
      expect(canonical).toStartWith('data:image/png;base64,');

      headerMime = 'invalid mime / payload';
      const fallback = await client.fetchArtifactBlobUrl('job_1', 'bad.bin');
      expect(fallback).toStartWith('data:application/octet-stream;base64,');
    } finally {
      URL.createObjectURL = origCreate;
    }
  });
});
