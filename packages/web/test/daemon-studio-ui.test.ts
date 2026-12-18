import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  DAEMON_STORAGE_KEYS,
  DaemonClient,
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
  NativeBuildController,
  resolveEffectiveBackendPreview,
} from '../src/native-build-controller.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const INDEX_HTML_PATH = path.join(REPO_ROOT, 'packages/web/public/index.html');

function createMockStorage(): NonNullable<DaemonBrowserEnv['sessionStorage']> & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function createChunkedNdjsonStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]!));
        index++;
      } else {
        controller.close();
      }
    },
  });
}

function createSampleReport(overrides: Partial<NativeVerifyReport> = {}): NativeVerifyReport {
  return {
    schemaVersion: 1,
    passed: true,
    platform: 'ios',
    executionMode: 'xenoci',
    provider: {
      name: 'xenoci',
      sponsor: 'XenoCI (Mac mini M4)',
      creditsUrl: 'https://docs.xenoci.com/setup',
    },
    device: {
      name: 'iPhone 16 Pro',
      udid: 'SIM-UDID-1',
      runtime: 'iOS 18.2',
    },
    build: {
      success: true,
      durationMs: 4200,
      cacheHit: false,
      appBundlePath: '/tmp/App.app',
      bundleId: 'dev.openpeach.demo',
      derivedDataPath: '/tmp/DerivedData',
      scheme: 'DemoApp',
      command: 'box build --platform ios',
    },
    launch: {
      launched: true,
      pid: 4242,
      coldLaunchMs: 850,
    },
    logs: {
      crashCount: 0,
      errorCount: 0,
      crashes: [],
      logExcerpt: [],
    },
    artifacts: {
      'screen-01.png': '/tmp/screen-01.png',
    },
    totalDurationMs: 6400,
    timestamp: '2026-12-18T14:00:00.000Z',
    ...overrides,
  };
}

describe('DaemonClient — Hybrid Mode Detection, Token Stripping & Auth Contract', () => {
  test('hosted mode strips ?token= via history.replaceState, persists to sessionStorage, and preserves other params', () => {
    const storage = createMockStorage();
    const replacedUrls: string[] = [];
    const secretToken = 'openpeach-hosted-secret-token-987654';

    const env: DaemonBrowserEnv = {
      location: {
        origin: 'https://indosaram.github.io',
        href: `https://indosaram.github.io/openpeach/?device=iphone-16-pro&daemon=http://127.0.0.1:4791&token=${secretToken}#stage`,
        pathname: '/openpeach/',
        search: `?device=iphone-16-pro&daemon=http://127.0.0.1:4791&token=${secretToken}`,
        hash: '#stage',
        protocol: 'https:',
        hostname: 'indosaram.github.io',
        port: '',
      },
      history: {
        state: { from: 'test' },
        replaceState(_data, _unused, url) {
          replacedUrls.push(String(url));
        },
      },
      sessionStorage: storage,
      daemonBootstrap: null,
    };

    const config = detectDaemonConfig(env);
    expect(config).toEqual({
      mode: 'hosted',
      baseUrl: 'http://127.0.0.1:4791',
      token: secretToken,
    });

    // Token must be stripped from URL immediately while preserving other params and hash
    expect(replacedUrls.length).toBe(1);
    expect(replacedUrls[0]).not.toContain(secretToken);
    expect(replacedUrls[0]).not.toContain('token=');
    expect(replacedUrls[0]).toContain('device=iphone-16-pro');
    expect(replacedUrls[0]).toContain('#stage');

    // Persisted in sessionStorage for same-tab reloads
    expect(storage.getItem(DAEMON_STORAGE_KEYS.TOKEN)).toBe(secretToken);
    expect(storage.getItem(DAEMON_STORAGE_KEYS.BASE_URL)).toBe('http://127.0.0.1:4791');

    // Public client state must never expose raw token
    const client = new DaemonClient({ env });
    const state = client.getState();
    expect(state.mode).toBe('hosted');
    expect(state.hasToken).toBe(true);
    expect(JSON.stringify(state)).not.toContain(secretToken);

    // WebSocket uses Sec-WebSocket-Protocol: openpeach-token.<token>
    const wsParams = client.getWebSocketConnectionParams('/ws');
    expect(wsParams.url).toBe('ws://127.0.0.1:4791/ws');
    expect(wsParams.protocols).toEqual([`${WS_TOKEN_SUBPROTOCOL_PREFIX}${secretToken}`]);
  });

  test('direct local daemon mode reads window.__OPENPEACH_DAEMON__ and sends Bearer auth on HTTP', async () => {
    const directToken = 'direct-local-token-abcdef123456';
    const capturedRequests: Array<{ url: string; auth: string | null }> = [];

    const healthPayload: DaemonHealthResponse = {
      ok: true,
      version: 1,
      platform: 'darwin',
      arch: 'arm64',
      pid: 12345,
      activeProjectId: 'proj-1',
      capabilities: {
        localXcode: true,
        xenociBox: false,
        remoteWorkerConfigured: false,
      },
    };

    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      capturedRequests.push({ url, auth: headers.get('Authorization') });
      if (url.endsWith('/api/daemon/health')) {
        return new Response(JSON.stringify(healthPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/daemon/projects')) {
        return new Response(JSON.stringify({ activeProjectId: 'proj-1', projects: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const client = new DaemonClient({
      env: {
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
        daemonBootstrap: {
          token: directToken,
          port: 4791,
        },
      },
      fetchImpl: fetchMock,
    });

    expect(client.getState().mode).toBe('direct');
    const connected = await client.connect();
    expect(connected).toBe(true);
    expect(client.getState().status).toBe('connected');
    expect(client.getState().health?.capabilities.localXcode).toBe(true);

    // Every HTTP call uses Authorization: Bearer and never ?token=
    expect(capturedRequests.length).toBeGreaterThanOrEqual(2);
    for (const req of capturedRequests) {
      expect(req.auth).toBe(`Bearer ${directToken}`);
      expect(req.url).not.toContain('token=');
    }
  });
});

describe('DaemonClient & NativeBuildController — Project Switching, NDJSON Streaming, Errors & Offline Fallback', () => {
  test('switches active local project via POST /api/daemon/projects/:id/activate', async () => {
    const projects: DaemonProjectEntry[] = [
      {
        id: 'proj-swift',
        name: 'Landmarks',
        rootPath: '/tmp/landmarks',
        framework: 'swiftui',
        lastOpenedAt: '2026-12-18T10:00:00.000Z',
      },
      {
        id: 'proj-rn',
        name: 'StickerSmash',
        rootPath: '/tmp/stickersmash',
        framework: 'rn',
        lastOpenedAt: '2026-12-18T11:00:00.000Z',
      },
    ];
    let activeProjectId = 'proj-swift';
    let activatedPath = '';

    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/daemon/health') {
        return new Response(
          JSON.stringify({
            ok: true,
            version: 1,
            platform: 'darwin',
            arch: 'arm64',
            pid: 99,
            activeProjectId,
            capabilities: { localXcode: true, xenociBox: true, remoteWorkerConfigured: false },
          } satisfies DaemonHealthResponse),
          { status: 200 }
        );
      }
      if (url.pathname === '/api/daemon/projects' && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ activeProjectId, projects }), { status: 200 });
      }
      if (url.pathname === '/api/daemon/projects/proj-rn/activate' && init?.method === 'POST') {
        activatedPath = url.pathname;
        activeProjectId = 'proj-rn';
        return new Response(JSON.stringify({ activeProjectId, project: projects[1] }), {
          status: 200,
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const client = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-1234567890abcdef' } },
      fetchImpl: fetchMock,
    });

    await client.connect();
    expect(client.getState().projects.map((p) => p.id)).toEqual(['proj-swift', 'proj-rn']);
    expect(client.getState().activeProjectId).toBe('proj-swift');

    const res = await client.activateProject('proj-rn');
    expect(activatedPath).toBe('/api/daemon/projects/proj-rn/activate');
    expect(res.activeProjectId).toBe('proj-rn');
    expect(client.getState().activeProjectId).toBe('proj-rn');
  });

  test('streams chunked NDJSON (upload -> build -> launch -> grade -> complete) and loads screenshot artifact', async () => {
    const report = createSampleReport();
    const events: NativeVerifyProgressEvent[] = [
      { type: 'phase', phase: 'upload', message: 'Uploading workspace archive', timestampMs: 100 },
      { type: 'phase', phase: 'build', message: 'Running box build --platform ios', timestampMs: 200 },
      { type: 'log', phase: 'build', message: 'Compiling ContentView.swift', timestampMs: 250 },
      { type: 'phase', phase: 'launch', message: 'Booting iPhone 16 Pro simulator', timestampMs: 300 },
      { type: 'artifact', phase: 'grade', message: 'Captured screenshot', artifactName: 'screen-01.png', timestampMs: 400 },
      { type: 'complete', phase: 'grade', message: 'Native verification passed', timestampMs: 500, report },
    ];

    // Split NDJSON lines across awkward chunk boundaries to test incremental buffering
    const fullNdjson = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
    const mid = Math.floor(fullNdjson.length / 2);
    const chunks = [fullNdjson.slice(0, mid), fullNdjson.slice(mid)];

    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/daemon/health') {
        return new Response(
          JSON.stringify({
            ok: true,
            version: 1,
            platform: 'linux',
            arch: 'x64',
            pid: 555,
            activeProjectId: 'proj-1',
            capabilities: { localXcode: false, xenociBox: true, remoteWorkerConfigured: false },
          } satisfies DaemonHealthResponse),
          { status: 200 }
        );
      }
      if (url.pathname === '/api/daemon/projects') {
        return new Response(JSON.stringify({ activeProjectId: 'proj-1', projects: [] }), { status: 200 });
      }
      if (url.pathname === '/api/daemon/native-verify' && init?.method === 'POST') {
        return new Response(JSON.stringify({ jobId: 'job-42', resolvedBackend: 'xenoci' }), {
          status: 200,
        });
      }
      if (url.pathname === '/api/daemon/native-verify/job-42/stream') {
        return new Response(createChunkedNdjsonStream(chunks), {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
        });
      }
      if (url.pathname === '/api/daemon/native-verify/job-42/artifacts/screen-01.png') {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const client = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-stream-1234567890' } },
      fetchImpl: fetchMock,
      createObjectURL: () => 'blob:openpeach-screen-01',
    });
    await client.connect();

    const controller = new NativeBuildController(client);
    expect(controller.getState().backendPreview.resolved).toBe('xenoci');
    expect(controller.getState().backendPreview.needsSetup).toBe(false);

    const observedPhases: string[] = [];
    controller.subscribe((s) => {
      const last = s.logs[s.logs.length - 1];
      if (last?.phase && observedPhases[observedPhases.length - 1] !== last.phase) {
        observedPhases.push(last.phase);
      }
    });

    const finalReport = await controller.runBuild();
    // Allow best-effort artifact fetch microtask to settle
    await new Promise((r) => setTimeout(r, 10));

    const state = controller.getState();
    expect(finalReport?.passed).toBe(true);
    expect(state.runStatus).toBe('passed');
    expect(state.resolvedBackend).toBe('xenoci');
    expect(state.steps).toEqual({
      upload: 'done',
      build: 'done',
      launch: 'done',
      grade: 'done',
    });
    expect(observedPhases).toEqual(['upload', 'build', 'launch', 'grade']);
    expect(state.logs.length).toBe(6);
    expect(state.screenshotUrl).toBe('blob:openpeach-screen-01');
    expect(state.errorExcerpt).toBeNull();
    controller.dispose();
  });

  test('renders failed native build with compiler file:line excerpt and error step state', async () => {
    const failedReport = createSampleReport({
      passed: false,
      build: {
        success: false,
        durationMs: 1800,
        cacheHit: false,
        appBundlePath: null,
        bundleId: null,
        derivedDataPath: '/tmp/DerivedData',
        scheme: 'DemoApp',
        command: 'box build --platform ios',
        stderrSnippet: "ContentView.swift:42:12: error: cannot find 'missingSymbol' in scope",
      },
      artifacts: {},
    });

    const streamText =
      [
        JSON.stringify({ type: 'phase', phase: 'upload', message: 'Uploaded', timestampMs: 10 }),
        JSON.stringify({ type: 'phase', phase: 'build', message: 'Compiling', timestampMs: 20 }),
        JSON.stringify({
          type: 'complete',
          phase: 'build',
          message: 'Build failed',
          timestampMs: 30,
          report: failedReport,
        }),
      ].join('\n') + '\n';

    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/daemon/health') {
        return new Response(
          JSON.stringify({
            ok: true,
            version: 1,
            platform: 'linux',
            arch: 'x64',
            pid: 555,
            activeProjectId: null,
            capabilities: { localXcode: false, xenociBox: true, remoteWorkerConfigured: false },
          } satisfies DaemonHealthResponse),
          { status: 200 }
        );
      }
      if (url.pathname === '/api/daemon/projects') {
        return new Response(JSON.stringify({ activeProjectId: null, projects: [] }), { status: 200 });
      }
      if (url.pathname === '/api/daemon/native-verify' && init?.method === 'POST') {
        return new Response(JSON.stringify({ jobId: 'job-err', resolvedBackend: 'xenoci' }), {
          status: 200,
        });
      }
      if (url.pathname === '/api/daemon/native-verify/job-err/stream') {
        return new Response(createChunkedNdjsonStream([streamText]), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const client = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-err-1234567890' } },
      fetchImpl: fetchMock,
    });
    await client.connect();
    const controller = new NativeBuildController(client);

    await controller.runBuild();
    const state = controller.getState();
    expect(state.runStatus).toBe('failed');
    expect(state.steps.build).toBe('error');
    expect(state.errorExcerpt).toContain('ContentView.swift:42:12: error:');
    controller.dispose();
  });

  test('gracefully falls back to offline state when daemon is unreachable and shows dual-option setup when backends are unavailable', async () => {
    const failingFetch = async (): Promise<Response> => {
      throw new TypeError('Failed to fetch');
    };

    const offlineClient = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-offline-123456' } },
      fetchImpl: failingFetch,
    });

    const ok = await offlineClient.connect();
    expect(ok).toBe(false);
    expect(offlineClient.getState().status).toBe('offline');
    expect(offlineClient.getState().error).toContain('Failed to fetch');

    // Neutral dual-option setup preview on Linux with no Xcode, no XenoCI Box, no remote worker
    const linuxHealth: DaemonHealthResponse = {
      ok: true,
      version: 1,
      platform: 'linux',
      arch: 'x64',
      pid: 777,
      activeProjectId: null,
      capabilities: {
        localXcode: false,
        xenociBox: false,
        remoteWorkerConfigured: false,
      },
    };
    const preview = resolveEffectiveBackendPreview('auto', linuxHealth);
    expect(preview.resolved).toBeNull();
    expect(preview.needsSetup).toBe(true);
    expect(preview.capabilities).toEqual({ local: false, xenoci: false, remote: false });
  });

  test('cancels an active native build via DELETE /api/daemon/native-verify/:jobId', async () => {
    let cancelledJobPath = '';
    const fetchMock = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      if (url.pathname === '/api/daemon/health') {
        return new Response(
          JSON.stringify({
            ok: true,
            version: 1,
            platform: 'darwin',
            arch: 'arm64',
            pid: 88,
            activeProjectId: 'proj-1',
            capabilities: { localXcode: true, xenociBox: false, remoteWorkerConfigured: false },
          } satisfies DaemonHealthResponse),
          { status: 200 }
        );
      }
      if (url.pathname === '/api/daemon/projects') {
        return new Response(JSON.stringify({ activeProjectId: 'proj-1', projects: [] }), { status: 200 });
      }
      if (url.pathname === '/api/daemon/native-verify' && init?.method === 'POST') {
        return new Response(JSON.stringify({ jobId: 'job-cancel', resolvedBackend: 'local' }), {
          status: 200,
        });
      }
      if (url.pathname === '/api/daemon/native-verify/job-cancel/stream') {
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(
              new TextEncoder().encode(
                JSON.stringify({ type: 'phase', phase: 'build', message: 'Compiling...', timestampMs: 1 }) + '\n'
              )
            );
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (url.pathname === '/api/daemon/native-verify/job-cancel' && init?.method === 'DELETE') {
        cancelledJobPath = url.pathname;
        return new Response(null, { status: 204 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const client = new DaemonClient({
      env: { daemonBootstrap: { baseUrl: 'http://127.0.0.1:4791', token: 'tok-cancel-123456' } },
      fetchImpl: fetchMock,
    });
    await client.connect();
    const controller = new NativeBuildController(client);

    const runPromise = controller.runBuild();
    await new Promise((r) => setTimeout(r, 20));
    await controller.cancelBuild();
    await runPromise;

    expect(cancelledJobPath).toBe('/api/daemon/native-verify/job-cancel');
    expect(controller.getState().runStatus).toBe('cancelled');
    controller.dispose();
  });

  test('readNdjsonStream ignores blank/malformed lines and handles trailing line without newline', async () => {
    const received: NativeVerifyProgressEvent[] = [];
    const stream = createChunkedNdjsonStream([
      '\n',
      'not-json\n',
      JSON.stringify({ type: 'log', phase: 'build', message: 'step 1', timestampMs: 1 }),
    ]);
    const report = await readNdjsonStream(stream, (e) => received.push(e));
    expect(report).toBeNull();
    expect(received.length).toBe(1);
    expect(received[0]!.message).toBe('step 1');
  });
});

describe('Browser Studio DOM Contract (DESIGN.md §8) & Visual Hygiene', () => {
  test('preserves 100% of DESIGN.md §8 DOM IDs and includes all new daemon & native build drawer IDs', () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

    const preservedIds = [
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
      'pill-ws',
      'pill-role',
      'btn-toggle-inspector',
      'btn-toggle-mock-panel',
      'btn-rotate-device',
      'btn-toggle-safe-area',
      'btn-toggle-perf',
      'btn-capture-png',
      'btn-qr-share',
    ];
    for (const id of preservedIds) {
      expect(html).toContain(`id="${id}"`);
    }

    const newIds = [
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
      'native-build-summary',
      'native-build-screenshot',
      'native-build-setup-card',
      'btn-native-build-run',
      'btn-native-build-cancel',
    ];
    for (const id of newIds) {
      expect(html).toContain(`id="${id}"`);
    }

    // Neutral dual-option setup card mentions both XenoCI Managed Mac and BYO openpeach worker
    expect(html).toContain('npm i -g @xenoci/box');
    expect(html).toContain('openpeach worker');

    // DESIGN.md hygiene: zero coloured border-left: 2px and zero emojis in the UI
    expect(html).not.toMatch(/border-left\s*:\s*2px/);
    expect(html).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });
});
