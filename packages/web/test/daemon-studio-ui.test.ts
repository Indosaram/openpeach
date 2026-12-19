import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  DAEMON_PROTOCOL_VERSION,
  DAEMON_STORAGE_KEYS,
  DaemonClient,
  DirectWorkerClient,
  WS_TOKEN_SUBPROTOCOL_PREFIX,
  detectDaemonConfig,
  readNdjsonStream,
  type DaemonBrowserEnv,
  type DaemonHealthResponse,
  type DaemonProjectEntry,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from '../src/daemon-client.ts';
import {
  NATIVE_BUILD_STEPS,
  NativeBuildController,
  formatBackendDisplayName,
  formatElapsedDuration,
  mapPhaseToStep,
  mountNativeBuildStudio,
  resolveEffectiveBackendPreview,
} from '../src/native-build-controller.ts';
import {
  GitHubDispatchClient,
  PreviewHubController,
  mountStudioRemoteConsole,
} from '../src/browser-runtime.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const INDEX_HTML_PATH = path.join(REPO_ROOT, 'packages/web/public/index.html');
const CLI_TS_PATH = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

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

function makeProjects(): DaemonProjectEntry[] {
  return [
    {
      id: 'proj-alpha',
      name: 'Landmarks SwiftUI',
      rootPath: '/Users/dev/landmarks',
      framework: 'swiftui',
      lastOpenedAt: '2026-12-18T14:00:00.000Z',
    },
    {
      id: 'proj-beta',
      name: 'StickerSmash RN',
      rootPath: '/Users/dev/stickersmash',
      framework: 'rn',
      lastOpenedAt: '2026-12-18T14:05:00.000Z',
    },
  ];
}

/**
 * Minimal browser-like DOM stub for testing `mountNativeBuildStudio` without
 * launching a full browser process.
 */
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

  get firstChild(): StubElement | null {
    return this.children[0] ?? null;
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

  removeChild(child: StubElement): StubElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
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

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): StubElement[] {
    const out: StubElement[] = [];
    const visit = (el: StubElement) => {
      for (const ch of el.children) {
        if (
          (selector === '[data-backend]' && 'backend' in ch.dataset) ||
          (selector === '[data-step]' && 'step' in ch.dataset) ||
          (selector === '.backend-cap-dot' && ch.classes.has('backend-cap-dot')) ||
          (selector === 'code' && ch.tagName === 'CODE') ||
          (selector === '[data-copy-cmd], .btn-copy-cmd, button' &&
            ('copyCmd' in ch.dataset || ch.classes.has('btn-copy-cmd') || ch.tagName === 'BUTTON'))
        ) {
          out.push(ch);
        }
        visit(ch);
      }
    };
    visit(this);
    return out;
  }
}

function createStudioStubDocument() {
  const byId = new Map<string, StubElement>();
  const register = (tag: string, id: string, dataset: Record<string, string> = {}) => {
    const el = new StubElement(tag, id, dataset);
    byId.set(id, el);
    return el;
  };

  const projectSwitcher = register('div', 'project-switcher');
  projectSwitcher.hidden = true;
  const projectSelector = register('select', 'project-selector');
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
  for (const key of ['auto', 'local', 'xenoci', 'remote']) {
    const btn = new StubElement('button', '', { backend: key });
    const dot = new StubElement('span', '', { available: 'false' });
    dot.classes.add('backend-cap-dot');
    btn.appendChild(dot);
    backendSelector.appendChild(btn);
  }

  register('p', 'native-backend-capability-note');
  register('button', 'btn-native-recheck');
  const remoteFields = register('div', 'native-remote-fields');
  remoteFields.hidden = true;
  register('select', 'native-remote-profile-select');
  register('button', 'btn-native-remote-save');
  register('button', 'btn-native-remote-delete');
  register('input', 'native-remote-url');
  register('input', 'native-remote-token');
  register('button', 'btn-native-remote-test');
  const remoteTestStatus = register('div', 'native-remote-test-status');
  remoteTestStatus.hidden = true;
  register('button', 'btn-native-build-run');
  register('button', 'btn-native-build-cancel');
  register('span', 'native-build-timer');
  const setupCard = register('section', 'native-build-setup-card');
  setupCard.hidden = true;

  const cmdHint = new StubElement('div');
  cmdHint.classes.add('daemon-cmd-hint');
  const cmdCode = new StubElement('code');
  cmdCode.textContent = '$ openpeach worker --token <secret>';
  const copyBtn = new StubElement('button', '', { copyCmd: 'openpeach worker --token <secret>' });
  copyBtn.classes.add('btn-copy-cmd');
  copyBtn.textContent = 'Copy';
  cmdHint.appendChild(cmdCode);
  cmdHint.appendChild(copyBtn);
  setupCard.appendChild(cmdHint);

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

  register('details', 'native-gh-dispatch-section');
  register('div', 'native-gh-dispatch-root');

  const btnTogglePreview = register('button', 'btn-toggle-preview-hub');
  btnTogglePreview.hidden = true;
  register('button', 'btn-close-preview-hub');
  register('aside', 'preview-hub-drawer');
  const previewRoot = register('div', 'preview-hub-root');
  previewRoot.hidden = true;

  register('aside', 'mock-control-panel');
  register('button', 'btn-toggle-mock-panel');

  const docListeners = new Map<string, Set<EventListener>>();

  const doc = {
    getElementById(id: string) {
      return byId.get(id) ?? null;
    },
    querySelectorAll(selector: string) {
      if (selector === '.daemon-cmd-hint') {
        return [cmdHint];
      }
      return [];
    },
    createElement(tag: string) {
      return new StubElement(tag);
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

  return { doc: doc as unknown as Document, byId };
}

describe('Wave 2 Task 6 — Hosted Mode Token Stripping & Daemon Auth Contract', () => {
  test('strips ?token= via history.replaceState, persists to sessionStorage, and keeps token out of URLs and public state', () => {
    const storage = createMockStorage();
    const replacedUrls: string[] = [];

    const env: DaemonBrowserEnv = {
      location: {
        origin: 'https://openpeach.dev',
        href: 'https://openpeach.dev/studio?daemon=http://127.0.0.1:4791&token=op_secret_tok_999&target=swift#panel',
        pathname: '/studio',
        search: '?daemon=http://127.0.0.1:4791&token=op_secret_tok_999&target=swift',
        hash: '#panel',
        protocol: 'https:',
        hostname: 'openpeach.dev',
        port: '',
      },
      history: {
        state: { prev: true },
        replaceState(_data, _unused, url) {
          replacedUrls.push(String(url ?? ''));
        },
      },
      sessionStorage: storage,
    };

    const config = detectDaemonConfig(env);
    expect(config).toEqual({
      baseUrl: 'http://127.0.0.1:4791',
      token: 'op_secret_tok_999',
      mode: 'hosted',
    });

    // Token must be stripped immediately from URL bar while preserving other params & hash
    expect(replacedUrls.length).toBe(1);
    expect(replacedUrls[0]).not.toContain('op_secret_tok_999');
    expect(replacedUrls[0]).not.toContain('token=');
    expect(replacedUrls[0]).toContain('daemon=http');
    expect(replacedUrls[0]).toContain('target=swift');
    expect(replacedUrls[0]!.endsWith('#panel')).toBe(true);

    // Persisted in sessionStorage for tab reload
    expect(storage.store.get(DAEMON_STORAGE_KEYS.BASE_URL)).toBe('http://127.0.0.1:4791');
    expect(storage.store.get(DAEMON_STORAGE_KEYS.TOKEN)).toBe('op_secret_tok_999');

    // Public state snapshot never exposes raw token
    const client = new DaemonClient({ env });
    const snapshot = client.getState();
    expect(snapshot.mode).toBe('hosted');
    expect(snapshot.hasToken).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain('op_secret_tok_999');

    // WebSocket auth uses Sec-WebSocket-Protocol subprotocol, never query param
    const wsParams = client.getWebSocketConnectionParams('/ws');
    expect(wsParams.url).toBe('ws://127.0.0.1:4791/ws');
    expect(wsParams.url).not.toContain('token');
    expect(wsParams.protocols).toEqual([`${WS_TOKEN_SUBPROTOCOL_PREFIX}op_secret_tok_999`]);
  });

  test('detects Direct Local Daemon mode from window.__OPENPEACH_DAEMON__ without touching history', () => {
    let replaceCalls = 0;
    const env: DaemonBrowserEnv = {
      location: {
        origin: 'http://127.0.0.1:4791',
        href: 'http://127.0.0.1:4791/',
        pathname: '/',
        search: '',
        hash: '',
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: '4791',
      },
      history: {
        replaceState() {
          replaceCalls++;
        },
      },
      daemonBootstrap: {
        token: 'local-direct-tok',
        port: 4791,
        activeProjectId: 'proj-alpha',
      },
    };

    const client = new DaemonClient({ env });
    expect(client.getState().mode).toBe('direct');
    expect(client.getState().baseUrl).toBe('http://127.0.0.1:4791');
    expect(client.getState().activeProjectId).toBe('proj-alpha');
    expect(replaceCalls).toBe(0);
  });
});

describe('Wave 2 Task 6 — Project Switcher & Multi-Project Activation', () => {
  test('hides #project-switcher in single-project/offline mode and activates selected project in multi-project mode', async () => {
    const requests: Array<{ url: string; method: string; auth: string | null }> = [];
    let projectList: DaemonProjectEntry[] = [makeProjects()[0]!];
    let activeProjectId = 'proj-alpha';

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      requests.push({ url, method, auth: headers.get('Authorization') });

      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth({ activeProjectId })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/daemon/projects') && method === 'GET') {
        return new Response(JSON.stringify({ projects: projectList, activeProjectId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/daemon/projects/proj-beta/activate') && method === 'POST') {
        activeProjectId = 'proj-beta';
        return new Response(JSON.stringify({ activeProjectId: 'proj-beta' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }) as typeof fetch;

    const { doc, byId } = createStudioStubDocument();
    const daemonClient = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-proj' } },
      fetchImpl,
    });
    const activatedIds: string[] = [];
    const studio = mountNativeBuildStudio({
      doc,
      daemonClient,
      autoConnect: false,
      onProjectActivated: (id) => activatedIds.push(id),
    });

    // Offline before connect -> hidden
    expect(byId.get('project-switcher')!.hidden).toBe(true);

    // Connected with 1 project (single-project mode) -> stays cleanly hidden
    expect(await daemonClient.connect()).toBe(true);
    expect(byId.get('project-switcher')!.hidden).toBe(true);

    // Connected with 2 projects -> visible and populated
    projectList = makeProjects();
    await daemonClient.listProjects();
    const switcher = byId.get('project-switcher')!;
    const select = byId.get('project-selector')!;
    expect(switcher.hidden).toBe(false);
    expect(select.options.map((o) => [o.value, o.textContent])).toEqual([
      ['proj-alpha', 'Landmarks SwiftUI'],
      ['proj-beta', 'StickerSmash RN'],
    ]);
    expect(select.value).toBe('proj-alpha');

    // Switch project via DOM change event -> POST /api/daemon/projects/proj-beta/activate
    select.value = 'proj-beta';
    select.dispatchEvent('change');
    await new Promise((r) => setTimeout(r, 15));

    expect(daemonClient.getState().activeProjectId).toBe('proj-beta');
    expect(activatedIds).toEqual(['proj-beta']);
    const activateReq = requests.find((r) => r.url.includes('/projects/proj-beta/activate'));
    expect(activateReq).toBeDefined();
    expect(activateReq!.method).toBe('POST');
    expect(activateReq!.auth).toBe('Bearer tok-proj');
    expect(activateReq!.url).not.toContain('tok-proj');

    studio.dispose();
  });
});

describe('Wave 2 Task 6 — NDJSON Streaming, Screenshot Preview & Error Rendering', () => {
  test('streams upload -> build -> launch -> grade -> complete across chunk boundaries and loads screenshot artifact', async () => {
    const finalReport: NativeVerifyReport = {
      schemaVersion: 1,
      passed: true,
      platform: 'ios',
      executionMode: 'xenoci',
      provider: {
        name: 'xenoci',
        sponsor: 'XenoCI (Mac mini M4)',
        machine: 'Apple M4 / 16GB',
      },
      device: { name: 'iPhone 16 Pro', udid: 'SIM-UDID-1', runtime: 'iOS 18.2' },
      totalDurationMs: 42800,
      build: {
        success: true,
        durationMs: 28100,
        cacheHit: false,
        appBundlePath: '/tmp/job-77/Landmarks.app',
        bundleId: 'com.example.Landmarks',
        derivedDataPath: '/tmp/job-77/DerivedData',
        scheme: 'Landmarks',
        command: 'xcodebuild -scheme Landmarks',
      },
      launch: { launched: true, pid: 9012, coldLaunchMs: 1120 },
      logs: { crashCount: 0, errorCount: 0, crashes: [], logExcerpt: [] },
      artifacts: { 'screenshot.png': '/tmp/job-77/screenshot.png' },
      timestamp: '2026-12-18T14:40:00.000Z',
    };

    const events: NativeVerifyProgressEvent[] = [
      { type: 'phase', phase: 'upload', message: 'Uploading workspace tarball (1.8 MB)', timestampMs: 1001 },
      { type: 'log', phase: 'build', message: 'xcodebuild -scheme Landmarks -destination generic/platform=iOS Simulator', timestampMs: 1002 },
      { type: 'phase', phase: 'launch', message: 'Booting iPhone 16 Pro simulator', timestampMs: 1003 },
      { type: 'phase', phase: 'grade', message: 'Capturing final frame and verifying assertions', timestampMs: 1004 },
      { type: 'artifact', phase: 'grade', message: 'Captured screenshot.png', artifactName: 'screenshot.png', timestampMs: 1005 },
      { type: 'complete', phase: 'grade', message: 'Native iOS verification passed', report: finalReport, timestampMs: 1006 },
    ];

    // Intentionally split NDJSON lines across awkward chunk boundaries
    const serialized = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
    const mid = Math.floor(serialized.length / 2);
    const streamChunks = [serialized.slice(0, mid), serialized.slice(mid)];

    const authHeadersSeen: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (headers.get('Authorization')) {
        authHeadersSeen.push(headers.get('Authorization')!);
      }

      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth()), { status: 200 });
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ projects: makeProjects(), activeProjectId: 'proj-alpha' }), { status: 200 });
      }
      if (url.endsWith('/api/daemon/native-verify') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            jobId: 'job-77',
            resolvedBackend: 'xenoci',
            streamUrl: '/api/daemon/native-verify/job-77/stream',
          }),
          { status: 202 }
        );
      }
      if (url.endsWith('/api/daemon/native-verify/job-77/stream')) {
        return new Response(createNdjsonStream(streamChunks), {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson' },
        });
      }
      if (url.endsWith('/api/daemon/native-verify/job-77/artifacts/screenshot.png')) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }) as typeof fetch;

    const { doc, byId } = createStudioStubDocument();
    const daemonClient = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-stream' } },
      fetchImpl,
      createObjectURL: () => 'blob:openpeach-shot-77',
    });
    const controller = new NativeBuildController(daemonClient);
    const studio = mountNativeBuildStudio({ doc, daemonClient, controller, autoConnect: false });

    await daemonClient.connect();
    controller.setBackend('xenoci');
    const observedPhases: string[] = [];
    const unsub = controller.subscribe((s) => {
      for (const step of NATIVE_BUILD_STEPS) {
        if (s.steps[step] === 'active' && !observedPhases.includes(step)) {
          observedPhases.push(step);
        }
      }
    });

    const report = await controller.runBuild({ scheme: 'Landmarks' });
    // Allow microtask for best-effort screenshot blob fetch
    await new Promise((r) => setTimeout(r, 15));
    unsub();

    expect(report?.passed).toBe(true);
    expect(observedPhases).toEqual(['upload', 'build', 'launch', 'grade']);

    const finalState = controller.getState();
    expect(finalState.runStatus).toBe('passed');
    expect(finalState.steps).toEqual({
      upload: 'done',
      build: 'done',
      launch: 'done',
      grade: 'done',
    });
    expect(finalState.screenshotUrl).toBe('blob:openpeach-shot-77');
    expect(finalState.logs.length).toBe(6);

    // Verify rendered DOM elements
    expect(byId.get('native-build-summary')!.hidden).toBe(false);
    expect(byId.get('native-build-summary-status')!.textContent).toBe('PASS');
    expect(byId.get('native-build-summary-meta')!.textContent).toContain('XenoCI (Mac mini M4)');
    expect(byId.get('native-build-summary-meta')!.textContent).toContain('42.8s');
    expect(byId.get('native-build-screenshot-wrap')!.hidden).toBe(false);
    expect(byId.get('native-build-screenshot')!.src).toBe('blob:openpeach-shot-77');
    expect(byId.get('native-build-log')!.textContent).toContain('Uploading workspace tarball');
    expect(byId.get('native-build-log')!.textContent).toContain('Native iOS verification passed');
    expect(byId.get('native-build-error-excerpt')!.hidden).toBe(true);
    expect(authHeadersSeen.every((h) => h === 'Bearer tok-stream')).toBe(true);

    studio.dispose();
  });

  test('renders compiler error excerpts cleanly and marks active phase as error', async () => {
    const failedReport: NativeVerifyReport = {
      schemaVersion: 1,
      passed: false,
      platform: 'ios',
      executionMode: 'local',
      device: { name: 'iPhone 16 Pro', udid: 'SIM-UDID-ERR', runtime: 'iOS 18.2' },
      totalDurationMs: 6400,
      build: {
        success: false,
        durationMs: 6400,
        cacheHit: false,
        appBundlePath: null,
        bundleId: null,
        derivedDataPath: '/tmp/job-err/DerivedData',
        scheme: 'Landmarks',
        command: 'xcodebuild -scheme Landmarks',
        stderrSnippet: 'ContentView.swift:14:9: error: cannot find type "MissingView" in scope',
      },
      launch: { launched: false, pid: null, coldLaunchMs: null },
      logs: { crashCount: 0, errorCount: 1, crashes: [], logExcerpt: [] },
      artifacts: {},
      timestamp: '2026-12-18T14:41:00.000Z',
    };
    const events: NativeVerifyProgressEvent[] = [
      { type: 'phase', phase: 'upload', message: 'Prepared local workspace', timestampMs: 1 },
      { type: 'phase', phase: 'build', message: 'Compiling SwiftUI target', timestampMs: 2 },
      { type: 'error', phase: 'build', message: 'xcodebuild exited with code 65', timestampMs: 3 },
      { type: 'complete', phase: 'build', message: 'Build failed', report: failedReport, timestampMs: 4 },
    ];
    const ndjson = events.map((e) => JSON.stringify(e)).join('\n') + '\n';

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(makeHealth()), { status: 200 });
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
      }
      if (url.endsWith('/api/daemon/native-verify') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ jobId: 'job-err', resolvedBackend: 'local', streamUrl: '/api/daemon/native-verify/job-err/stream' }),
          { status: 202 }
        );
      }
      if (url.endsWith('/api/daemon/native-verify/job-err/stream')) {
        return new Response(createNdjsonStream([ndjson]), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }) as typeof fetch;

    const { doc, byId } = createStudioStubDocument();
    const daemonClient = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-err' } },
      fetchImpl,
    });
    const controller = new NativeBuildController(daemonClient);
    const studio = mountNativeBuildStudio({ doc, daemonClient, controller, autoConnect: false });

    await daemonClient.connect();
    await controller.runBuild();

    const state = controller.getState();
    expect(state.runStatus).toBe('failed');
    expect(state.steps.upload).toBe('done');
    expect(state.steps.build).toBe('error');
    expect(state.errorExcerpt).toContain('cannot find type "MissingView" in scope');

    expect(byId.get('native-build-summary')!.hidden).toBe(false);
    expect(byId.get('native-build-summary-status')!.textContent).toBe('FAIL');
    expect(byId.get('native-build-error-excerpt')!.hidden).toBe(false);
    expect(byId.get('native-build-error-excerpt')!.textContent).toContain('ContentView.swift:14:9');

    studio.dispose();
  });

  test('readNdjsonStream ignores malformed lines and preserves valid events', async () => {
    const received: NativeVerifyProgressEvent[] = [];
    const stream = createNdjsonStream([
      'not-json\n{"type":"phase","phase":"upload","message":"ok","timestampMs":1}\n',
      '\n{"type":"complete","phase":"grade","message":"done","report":{"passed":true,"executionMode":"local","totalDurationMs":100},"timestampMs":2}\n',
    ]);
    const report = await readNdjsonStream(stream, (ev) => received.push(ev));
    expect(received.length).toBe(2);
    expect(report?.passed).toBe(true);
  });
});

describe('Wave 2 Task 6 — Offline Fallback, Setup Card & Helper Formatting', () => {
  test('degrades cleanly when daemon is offline or unreachable without throwing', async () => {
    const fetchImpl = (async () => {
      throw new Error('ECONNREFUSED 127.0.0.1:4791');
    }) as unknown as typeof fetch;

    const { doc, byId } = createStudioStubDocument();
    const daemonClient = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-offline' } },
      fetchImpl,
    });
    const controller = new NativeBuildController(daemonClient);
    const studio = mountNativeBuildStudio({ doc, daemonClient, controller, autoConnect: false });

    const connected = await daemonClient.connect();
    expect(connected).toBe(false);
    expect(daemonClient.getState().status).toBe('offline');
    expect(daemonClient.getState().error).toContain('ECONNREFUSED');

    // UI stays in clean offline fallback state
    expect(byId.get('project-switcher')!.hidden).toBe(true);
    expect(byId.get('native-build-offline-banner')!.hidden).toBe(false);
    expect(byId.get('btn-native-build-run')!.disabled).toBe(true);
    expect(byId.get('native-build-conn-badge')!.textContent).toBe('Offline');

    // Calling runBuild while offline records clear error instead of crashing
    const res = await controller.runBuild();
    expect(res).toBeNull();
    expect(controller.getState().runStatus).toBe('failed');
    expect(controller.getState().errorExcerpt).toContain('Connect a local OpenPeach daemon');

    studio.dispose();
  });

  test('reveals neutral dual-option setup card when connected host has no native backends configured', async () => {
    const linuxHealth = makeHealth({
      platform: 'linux',
      arch: 'x64',
      capabilities: {
        localXcode: false,
        xenociBox: false,
        remoteWorkerConfigured: false,
      },
    });

    const preview = resolveEffectiveBackendPreview('auto', linuxHealth, '');
    expect(preview.resolved).toBeNull();
    expect(preview.needsSetup).toBe(true);

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(linuxHealth), { status: 200 });
      }
      return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
    }) as typeof fetch;

    const { doc, byId } = createStudioStubDocument();
    const daemonClient = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-linux' } },
      fetchImpl,
    });
    const controller = new NativeBuildController(daemonClient);
    const studio = mountNativeBuildStudio({ doc, daemonClient, controller, autoConnect: false });

    await daemonClient.connect();
    expect(byId.get('native-build-setup-card')!.hidden).toBe(false);

    // Configuring a BYO remote URL resolves Auto -> BYO Remote and hides setup card
    controller.setRemoteConfig('http://mac-mini.local:4789', 'worker-secret');
    expect(controller.getState().backendPreview.resolved).toBe('remote');
    expect(byId.get('native-build-setup-card')!.hidden).toBe(true);

    studio.dispose();
  });

  test('maps phases and formats elapsed durations & backend labels cleanly', () => {
    expect(mapPhaseToStep('upload')).toBe('upload');
    expect(mapPhaseToStep('build')).toBe('build');
    expect(mapPhaseToStep('boot')).toBe('launch');
    expect(mapPhaseToStep('install')).toBe('launch');
    expect(mapPhaseToStep('launch')).toBe('launch');
    expect(mapPhaseToStep('replay')).toBe('grade');
    expect(mapPhaseToStep('profile')).toBe('grade');
    expect(mapPhaseToStep('grade')).toBe('grade');
    expect(formatElapsedDuration(0)).toBe('0.0s');
    expect(formatElapsedDuration(12345)).toBe('12.3s');
    expect(formatBackendDisplayName('local')).toBe('Local Mac');
    expect(formatBackendDisplayName('xenoci')).toBe('XenoCI (Mac mini M4)');
    expect(formatBackendDisplayName('remote')).toBe('BYO Remote Mac');
  });
});

describe('Wave 2 Task 6 — DESIGN.md §8 Preserved DOM IDs & Visual Hygiene', () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

  test('preserves 100% of DESIGN.md §8 Simulator DOM IDs alongside new Hybrid Studio IDs', () => {
    const requiredDomIds = [
      // Core DESIGN.md §8 preserved IDs
      'sim-canvas',
      'device-bezel',
      'device-selector',
      'target-switcher',
      'collab-toolbar',
      'inspector-drawer',
      'mock-control-panel',
      'perf-hud',
      'hmr-hud',
      'qr-share-popover',
      'scrubber',
      'a11y-tree',
      'tauri-webview-stage',
      'desktop-window-chrome',
      'hmr-error-banner',
      'safe-area-overlay',
      'inspector-overlay',
      'openpeach-ime-input',
      // #pill-* hooks
      'pill-ws',
      'pill-role',
      'pill-target',
      'pill-device',
      'pill-gpu',
      'pill-font',
      // #btn-* hooks
      'btn-rotate-device',
      'btn-toggle-safe-area',
      'btn-toggle-inspector',
      'btn-toggle-perf',
      'btn-capture-png',
      'btn-qr-share',
      'btn-toggle-mock-panel',
      'btn-close-inspector',
      'btn-close-mock-panel',
      'btn-qa',
      'btn-reset',
      'btn-claim',
      'btn-damage',
      'btn-hitbox',
      'btn-color-scheme',
      'btn-load-rec',
      'btn-go-live',
      'btn-download-rec',
      'btn-send-text',
      'btn-copy-share-url',
      // #insp-* hooks
      'insp-type',
      'insp-frame',
      'insp-bg',
      'insp-font',
      'insp-radius',
      'insp-padding',
      // #mock-* hooks
      'mock-gps-current',
      'mock-gps-presets',
      'mock-gps-lat',
      'mock-gps-lng',
      'mock-gps-apply',
      'mock-gps-error',
      // Wave 2 Task 6 Hybrid Studio IDs
      'project-switcher',
      'project-selector',
      'btn-daemon-pair',
      'daemon-pairing-popover',
      'btn-toggle-native-build',
      'native-build-drawer',
      'native-backend-selector',
      'native-build-stepper',
      'native-build-timer',
      'native-build-log',
      'native-build-screenshot',
      'native-build-summary',
      'native-build-setup-card',
      'btn-native-build-run',
      'btn-native-build-cancel',
      // Wave 3 Task 7 Remote Console, Native UX & Preview Hub IDs
      'native-remote-profile-select',
      'btn-native-remote-save',
      'btn-native-remote-delete',
      'btn-native-remote-test',
      'native-remote-test-status',
      'btn-native-recheck',
      'native-gh-dispatch-section',
      'native-gh-dispatch-root',
      'btn-toggle-preview-hub',
      'btn-close-preview-hub',
      'preview-hub-drawer',
      'preview-hub-root',
    ];

    for (const id of requiredDomIds) {
      expect(html).toContain(`id="${id}"`);
    }

    // Worker default port placeholder is :4789 (never stale :4792)
    expect(html).toContain('placeholder="http://mac-mini.local:4789"');
    expect(html).not.toContain('http://mac-mini.local:4792');
  });

  test('enforces DESIGN.md tokens: zero coloured border-left: 2px, 16px inline SVG on native build button, tabular-nums timer, and zero emojis in new studio UI', () => {
    expect(html).not.toMatch(/border-left:\s*2px/i);
    expect(html).toMatch(/\.native-timer[\s\S]*?font-variant-numeric:\s*tabular-nums/);

    // 16px inline SVG inside #btn-toggle-native-build & #btn-toggle-preview-hub
    const btnMatch = html.match(/id="btn-toggle-native-build"[\s\S]*?<\/button>/);
    expect(btnMatch).not.toBeNull();
    expect(btnMatch![0]).toContain('<svg width="16" height="16"');

    const previewBtnMatch = html.match(/id="btn-toggle-preview-hub"[\s\S]*?<\/button>/);
    expect(previewBtnMatch).not.toBeNull();
    expect(previewBtnMatch![0]).toContain('<svg width="16" height="16"');
    expect(previewBtnMatch![0]).toContain('hidden');

    // Dual-option neutral setup card mentions both XenoCI Managed Mac sponsor and BYO openpeach worker
    const drawerMatch = html.match(/id="native-build-drawer"[\s\S]*?<\/aside>/);
    expect(drawerMatch).not.toBeNull();
    expect(drawerMatch![0]).toContain('XenoCI Managed Mac');
    expect(drawerMatch![0]).toContain('Sponsor');
    expect(drawerMatch![0]).toContain('openpeach worker');
    expect(drawerMatch![0]).toContain('Cloud CI Dispatch (GitHub Actions)');

    // Inline 16x16 SVGs on Re-check, Test Connection, and .btn-copy-cmd buttons
    const recheckBtnMatch = html.match(/id="btn-native-recheck"[\s\S]*?<\/button>/);
    expect(recheckBtnMatch).not.toBeNull();
    expect(recheckBtnMatch![0]).toContain('<svg width="16" height="16"');

    const testBtnMatch = html.match(/id="btn-native-remote-test"[\s\S]*?<\/button>/);
    expect(testBtnMatch).not.toBeNull();
    expect(testBtnMatch![0]).toContain('<svg width="16" height="16"');

    const copyButtons = html.match(/class="btn-copy-cmd"[\s\S]*?<\/button>/g) ?? [];
    expect(copyButtons.length).toBeGreaterThanOrEqual(4);
    for (const copyBtn of copyButtons) {
      expect(copyBtn).toContain('<svg width="16" height="16"');
    }

    const previewDrawerMatch = html.match(/id="preview-hub-drawer"[\s\S]*?<\/aside>/);
    expect(previewDrawerMatch).not.toBeNull();
    expect(previewDrawerMatch![0]).toContain('<svg width="16" height="16"');

    // Zero emojis across new Hybrid Studio & Preview Hub HTML blocks
    const emojiRe = /\p{Extended_Pictographic}/u;
    expect(emojiRe.test(btnMatch![0])).toBe(false);
    expect(emojiRe.test(previewBtnMatch![0])).toBe(false);
    expect(emojiRe.test(drawerMatch![0])).toBe(false);
    expect(emojiRe.test(previewDrawerMatch![0])).toBe(false);

    const popoverMatch = html.match(/id="daemon-pairing-popover"[\s\S]*?<\/div>\s*<button\s+id="btn-toggle-native-build"/);
    expect(popoverMatch).not.toBeNull();
    expect(emojiRe.test(popoverMatch![0])).toBe(false);
  });
});

describe('Wave 3 Task 7 — Remote Console Wiring, Native UX & Preview Hub Integration', () => {
  test('hides [data-backend="local"] on non-macOS hosts, tests /v1/health directly when offline, re-checks capabilities, and copies setup commands', async () => {
    const requestedUrls: string[] = [];
    let healthCallCount = 0;

    const daemonFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/api/daemon/health')) {
        healthCallCount++;
        return new Response(
          JSON.stringify(
            makeHealth({
              platform: 'linux',
              arch: 'x64',
              capabilities: {
                localXcode: false,
                xenociBox: healthCallCount > 1,
                remoteWorkerConfigured: false,
              },
            })
          ),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ projects: [], activeProjectId: null }), { status: 200 });
      }
      if (url.endsWith('/api/daemon/remote-profiles')) {
        return new Response(JSON.stringify({ profiles: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }) as typeof fetch;

    const workerFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      const headers = new Headers(init?.headers);
      if (url === 'http://mac-mini.local:4789/v1/health') {
        expect(headers.get('Authorization')).toBe('Bearer direct-secret');
        return new Response(
          JSON.stringify({ ok: true, protocolVersion: 1, platform: 'darwin', arch: 'arm64' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }) as typeof fetch;

    const copiedTexts: string[] = [];
    const { doc, byId } = createStudioStubDocument();
    const daemonClient = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-ux' } },
      fetchImpl: daemonFetch,
    });
    const directWorkerClient = new DirectWorkerClient({
      fetchImpl: workerFetch,
      env: { sessionStorage: createMockStorage() },
    });
    const studio = mountNativeBuildStudio({
      doc,
      daemonClient,
      directWorkerClient,
      autoConnect: false,
      clipboard: {
        async writeText(text: string) {
          copiedTexts.push(text);
        },
      },
    });

    // Connect on non-macOS (linux) -> [data-backend="local"] gets hidden = true while staying in DOM
    expect(await daemonClient.connect()).toBe(true);
    const localBtn = byId
      .get('native-backend-selector')!
      .querySelectorAll('[data-backend]')
      .find((b) => b.dataset.backend === 'local')!;
    expect(localBtn).toBeDefined();
    expect(localBtn.hidden).toBe(true);

    // Click Re-check -> hits /api/daemon/health?refresh=1 and picks up newly available xenociBox
    byId.get('btn-native-recheck')!.dispatchEvent('click');
    await new Promise((r) => setTimeout(r, 15));
    expect(requestedUrls.some((u) => u.includes('/api/daemon/health?refresh=1'))).toBe(true);
    expect(studio.controller.getState().backendPreview.capabilities.xenoci).toBe(true);

    // Click 1-click copy button on .daemon-cmd-hint -> writes command without leading "$ "
    const hintCopyBtn = (doc as unknown as { querySelectorAll: (s: string) => StubElement[] })
      .querySelectorAll('.daemon-cmd-hint')[0]!
      .querySelector('[data-copy-cmd], .btn-copy-cmd, button')!;
    hintCopyBtn.dispatchEvent('click');
    await new Promise((r) => setTimeout(r, 10));
    expect(copiedTexts).toEqual(['openpeach worker --token <secret>']);

    // Disconnect daemon, enter BYO remote worker URL/token, click Test Connection -> hits /v1/health
    daemonClient.disconnect();
    studio.controller.setBackend('remote');
    byId.get('native-remote-url')!.value = 'http://mac-mini.local:4789';
    byId.get('native-remote-token')!.value = 'direct-secret';
    byId.get('native-remote-url')!.dispatchEvent('input');
    byId.get('btn-native-remote-test')!.dispatchEvent('click');
    await new Promise((r) => setTimeout(r, 15));

    expect(requestedUrls).toContain('http://mac-mini.local:4789/v1/health');
    expect(byId.get('native-remote-test-status')!.hidden).toBe(false);
    expect(byId.get('native-remote-test-status')!.dataset.status).toBe('ok');
    expect(byId.get('native-remote-test-status')!.textContent).toContain('Connected');

    studio.dispose();
  });

  test('mountStudioRemoteConsole hides #btn-toggle-preview-hub when no previews.json is served and wires 3-way drawer mutual exclusion when available', async () => {
    // 1. Missing previews.json (404) -> #btn-toggle-preview-hub stays cleanly hidden
    const { doc: doc404, byId: byId404 } = createStudioStubDocument();
    const preview404 = new PreviewHubController({
      fetchImpl: async () => new Response('Not Found', { status: 404 }),
    });
    const console404 = mountStudioRemoteConsole({
      doc: doc404,
      autoConnect: false,
      previewHubController: preview404,
      previewHubAutoLoad: false,
      githubClient: new GitHubDispatchClient({ storage: createMockStorage() }),
    });
    await preview404.load();
    expect(byId404.get('btn-toggle-preview-hub')!.hidden).toBe(true);
    expect(console404.githubDispatch).not.toBeNull();
    expect(console404.githubDispatch!.elements.dispatchButton.textContent).toBe('Trigger CI Build');
    console404.dispose();

    // 2. Valid previews.json -> #btn-toggle-preview-hub becomes visible and mutually exclusive with Mock & Native drawers
    const { doc, byId } = createStudioStubDocument();
    const previewOk = new PreviewHubController({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            version: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            previews: [
              {
                previewId: 'pr-42',
                project: 'Landmarks',
                branch: 'feat/remote-console',
                prNumber: 42,
                commitSha: 'abcdef1234567',
                framework: 'swiftui',
                device: 'iphone-17-pro',
                url: '/previews/pr-42/',
                updatedAt: '2026-12-19T00:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    const consoleOk = mountStudioRemoteConsole({
      doc,
      autoConnect: false,
      previewHubController: previewOk,
      previewHubAutoLoad: false,
      githubClient: new GitHubDispatchClient({ storage: createMockStorage() }),
    });
    await previewOk.load();

    expect(byId.get('btn-toggle-preview-hub')!.hidden).toBe(false);

    // Open Native Build drawer, then open Preview Hub -> Native Build closes
    consoleOk.nativeBuildStudio.controller.setDrawerOpen(true);
    expect(byId.get('native-build-drawer')!.classList.contains('open')).toBe(true);
    byId.get('btn-toggle-preview-hub')!.dispatchEvent('click');
    expect(byId.get('preview-hub-drawer')!.classList.contains('open')).toBe(true);
    expect(byId.get('native-build-drawer')!.classList.contains('open')).toBe(false);

    // Press Escape -> Preview Hub closes
    (doc as unknown as { dispatchEvent: (t: string, e: Record<string, unknown>) => void }).dispatchEvent(
      'keydown',
      { key: 'Escape' }
    );
    expect(byId.get('preview-hub-drawer')!.classList.contains('open')).toBe(false);

    consoleOk.dispose();
  });

  test('CLI_USAGE documents share --update-manifest, worker --allow-origin, and init-ci --publish-preview', () => {
    const cliSource = fs.readFileSync(CLI_TS_PATH, 'utf8');
    expect(cliSource).toContain('openpeach share <dir> --serve');
    expect(cliSource).toContain('--update-manifest');
    expect(cliSource).toContain('openpeach worker --token <secret>');
    expect(cliSource).toContain('--allow-origin <origin>');
    expect(cliSource).toContain('openpeach init-ci');
    expect(cliSource).toContain('--publish-preview');
  });
});
