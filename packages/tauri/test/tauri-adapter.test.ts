import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import type {
  HmrErrorMessage,
  ServerStreamMessage,
  TauriIpcEventMessage,
  TauriReloadMessage,
} from '../../streaming/src/protocol.ts';
import {
  buildTauriIpcShimScript,
  buildTauriIpcShimTag,
  createTauriProjectAdapter,
  detectTauriProject,
  TauriProjectAdapter,
} from '../src/index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function listFilesRecursive(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, base));
    } else {
      out.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForMessage<T extends ServerStreamMessage>(
  messages: ServerStreamMessage[],
  predicate: (m: ServerStreamMessage) => m is T,
  timeoutMs = 60_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const msg of messages) {
      if (predicate(msg)) return msg;
    }
    await new Promise<void>((r) => setTimeout(r, 100));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for message. Received: ${JSON.stringify(messages)}`
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tauri v2 Browser IPC Shim (ipc-shim.ts)', () => {
  function evalShimInSandbox(opts: {
    openpeachPort: number;
    ipcToken: string;
    appName?: string;
    windowLabel?: string;
    fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  }) {
    const script = buildTauriIpcShimScript({
      openpeachPort: opts.openpeachPort,
      ipcToken: opts.ipcToken,
      appName: opts.appName ?? 'DemoApp',
      windowLabel: opts.windowLabel ?? 'main',
    });

    const messageListeners: Array<(ev: { data: unknown }) => void> = [];
    const customEvents: Array<{ type: string; detail: unknown }> = [];
    const parentMessages: unknown[] = [];
    const parentTargetOrigins: Array<string | undefined> = [];

    const mockWindow: Record<string, unknown> = {
      parent: {
        postMessage(msg: unknown, targetOrigin?: string) {
          parentMessages.push(msg);
          parentTargetOrigins.push(targetOrigin);
        },
      },
      addEventListener(type: string, cb: (ev: { data: unknown }) => void) {
        if (type === 'message') messageListeners.push(cb);
      },
      dispatchEvent(ev: { type: string; detail: unknown }) {
        customEvents.push(ev);
        return true;
      },
    };

    class MockCustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    }

    const sandbox: Record<string, unknown> = {
      window: mockWindow,
      fetch: opts.fetchImpl,
      CustomEvent: MockCustomEvent,
      console,
      Date,
      Math,
      Map,
      Array,
      Object,
      JSON,
      Error,
      Promise,
      Number,
      String,
      Boolean,
      encodeURIComponent,
    };

    vm.runInNewContext(script, sandbox);

    return {
      window: mockWindow as {
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>;
          transformCallback: (cb: (data: unknown) => void, once?: boolean) => number;
          runCallback: (id: number, data: unknown) => void;
          unregisterCallback: (id: number) => void;
          convertFileSrc: (filePath: string, protocol?: string) => string;
          metadata: {
            currentWindow: { label: string };
            currentWebview: { label: string; windowLabel: string };
          };
        };
        __TAURI_EVENT_PLUGIN_INTERNALS__: {
          unregisterListener: (event: string, eventId: number) => void;
        };
        __TAURI_IPC__: (msg: Record<string, unknown>) => void;
      },
      parentMessages,
      parentTargetOrigins,
      customEvents,
      dispatchWindowMessage(data: unknown) {
        for (const fn of messageListeners) {
          fn({ data });
        }
      },
    };
  }

  test('exposes __TAURI_INTERNALS__ metadata, convertFileSrc, transformCallback, and runCallback', () => {
    const { window: win } = evalShimInSandbox({
      openpeachPort: 4173,
      ipcToken: 'tok-abc-123',
      windowLabel: 'editor',
    });

    expect(win.__TAURI_INTERNALS__.metadata).toEqual({
      currentWindow: { label: 'editor' },
      currentWebview: { label: 'editor', windowLabel: 'editor' },
    });

    expect(win.__TAURI_INTERNALS__.convertFileSrc('assets/logo with space.png')).toBe(
      'http://127.0.0.1:4173/api/tauri/asset?path=assets%2Flogo%20with%20space.png'
    );
    expect(win.__TAURI_INTERNALS__.convertFileSrc('a/b.png', 'asset')).toBe(
      'http://127.0.0.1:4173/api/tauri/asset?path=a%2Fb.png&protocol=asset'
    );

    const seen: unknown[] = [];
    const persistentId = win.__TAURI_INTERNALS__.transformCallback((d) => seen.push(d), false);
    win.__TAURI_INTERNALS__.runCallback(persistentId, 'first');
    win.__TAURI_INTERNALS__.runCallback(persistentId, 'second');
    expect(seen).toEqual(['first', 'second']);

    const onceSeen: unknown[] = [];
    const onceId = win.__TAURI_INTERNALS__.transformCallback((d) => onceSeen.push(d), true);
    win.__TAURI_INTERNALS__.runCallback(onceId, 'only-once');
    win.__TAURI_INTERNALS__.runCallback(onceId, 'ignored');
    expect(onceSeen).toEqual(['only-once']);
  });

  test('handles plugin:event|listen, emit, unlisten, and __TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener', async () => {
    const fetchCalls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const { window: win, parentMessages, parentTargetOrigins, dispatchWindowMessage, customEvents } = evalShimInSandbox({
      openpeachPort: 4173,
      ipcToken: 'tok-events-xyz',
      fetchImpl: async (url, init) => {
        fetchCalls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body ?? '{}')),
        });
        return new Response(JSON.stringify({ ok: true, result: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const received: unknown[] = [];
    const handlerId = win.__TAURI_INTERNALS__.transformCallback((ev) => received.push(ev), false);
    const eventId = (await win.__TAURI_INTERNALS__.invoke('plugin:event|listen', {
      event: 'app://ping',
      handler: handlerId,
    })) as number;
    expect(typeof eventId).toBe('number');

    await win.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'app://ping',
      payload: { count: 1 },
    });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      event: 'app://ping',
      id: eventId,
      payload: { count: 1 },
    });
    expect(parentMessages.some((m) => (m as { type?: string }).type === 'tauri_ipc_event')).toBe(
      true
    );
    expect(parentTargetOrigins.length).toBeGreaterThan(0);
    expect(parentTargetOrigins.every((origin) => origin === 'http://127.0.0.1:4173')).toBe(true);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.headers['X-OpenPeach-Tauri-Token']).toBe('tok-events-xyz');

    // External incoming tauri_ipc_event (different payload) dispatches to listener
    dispatchWindowMessage({
      type: 'tauri_ipc_event',
      event: 'app://ping',
      payload: { count: 2 },
      windowLabel: 'main',
    });
    expect(received).toHaveLength(2);
    expect((received[1] as { payload: { count: number } }).payload.count).toBe(2);

    // Incoming tauri_reload dispatches custom event
    dispatchWindowMessage({
      type: 'tauri_reload',
      version: 2,
      scope: 'rust',
      changedFile: 'src-tauri/src/lib.rs',
      rebuildMs: 120,
      commands: ['greet'],
      timestampMs: Date.now(),
    });
    expect(customEvents.some((e) => e.type === 'openpeach:tauri-reload')).toBe(true);

    // Unregister via __TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener
    win.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener('app://ping', eventId);
    await win.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'app://ping',
      payload: { count: 3 },
    });
    expect(received).toHaveLength(2);

    // Also verify plugin:event|unlisten
    const received2: unknown[] = [];
    const h2 = win.__TAURI_INTERNALS__.transformCallback((ev) => received2.push(ev), false);
    const id2 = (await win.__TAURI_INTERNALS__.invoke('plugin:event|listen', {
      event: 'app://second',
      handler: h2,
    })) as number;
    await win.__TAURI_INTERNALS__.invoke('plugin:event|unlisten', {
      event: 'app://second',
      eventId: id2,
    });
    await win.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'app://second',
      payload: 'nope',
    });
    expect(received2).toHaveLength(0);
  });

  test('sends X-OpenPeach-Tauri-Token on invoke(), propagates errors, and escapes </script> in tag', async () => {
    const tag = buildTauriIpcShimTag({
      openpeachPort: 4173,
      ipcToken: 'secret-token',
      appName: 'Evil</script><script>alert(1)</script>',
    });
    expect(tag).toContain('<script data-openpeach-tauri-shim="true">');
    expect(tag).not.toContain('Evil</script>');
    expect(tag).toContain('\\u003c/script\\u003e');

    let capturedToken = '';
    const { window: win } = evalShimInSandbox({
      openpeachPort: 4173,
      ipcToken: 'secret-token-999',
      fetchImpl: async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        capturedToken = headers['X-OpenPeach-Tauri-Token'] ?? '';
        const body = JSON.parse(String(init?.body ?? '{}')) as { cmd: string; args: { name?: string } };
        if (body.cmd === 'greet') {
          return new Response(JSON.stringify({ ok: true, result: `Hi ${body.args.name}` }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({ ok: false, phase: 'ipc', error: `Unknown command "${body.cmd}"` }),
          { status: 400 }
        );
      },
    });

    const greeting = await win.__TAURI_INTERNALS__.invoke('greet', { name: 'Gemini' });
    expect(greeting).toBe('Hi Gemini');
    expect(capturedToken).toBe('secret-token-999');

    await expect(win.__TAURI_INTERNALS__.invoke('missing_cmd')).rejects.toThrow(
      'Unknown command "missing_cmd"'
    );

    // Tauri v1 __TAURI_IPC__ fallback
    const v1Result = await new Promise<unknown>((resolve, reject) => {
      const cbId = win.__TAURI_INTERNALS__.transformCallback(resolve, true);
      const errId = win.__TAURI_INTERNALS__.transformCallback(reject, true);
      win.__TAURI_IPC__({ cmd: 'greet', name: 'V1', callback: cbId, error: errId });
    });
    expect(v1Result).toBe('Hi V1');
  });
});

describe('TauriProjectAdapter — Full Lifecycle, Security & Real Rust Sidecar Integration', () => {
  test('detectTauriProject uses scanner for full projects and rejects non-Tauri dirs', () => {
    const dir = makeTempDir('op-t8-detect-');
    fs.mkdirSync(path.join(dir, 'src-tauri', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src-tauri', 'tauri.conf.json'),
      JSON.stringify({ productName: 'ScannerBackedApp', identifier: 'dev.openpeach.scanner' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dir, 'src-tauri', 'Cargo.toml'),
      '[package]\nname = "scanner-backed"\nversion = "0.1.0"\nedition = "2021"\n',
      'utf8'
    );

    const detected = detectTauriProject(dir);
    expect(detected).not.toBeNull();
    expect(detected?.kind).toBe('tauri');
    expect(detected?.appName).toBe('ScannerBackedApp');

    const empty = makeTempDir('op-t8-empty-');
    expect(detectTauriProject(empty)).toBeNull();
  });

  test(
    'runs full adapter lifecycle: proxy shim injection, token/Host/Origin 403 enforcement, real Rust invoke(), asset confinement, HMR reload, and zero leaks',
    async () => {
      const projectDir = makeTempDir('op-t8-project-');
      const outsideDir = makeTempDir('op-t8-outside-');
      const cacheBaseDir = makeTempDir('op-t8-cache-');

      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET_OUTSIDE', 'utf8');
      fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(projectDir, 'assets', 'hello.txt'), 'ASSET_OK_CONTENT', 'utf8');
      fs.symlinkSync(
        path.join(outsideDir, 'secret.txt'),
        path.join(projectDir, 'assets', 'escape-link.txt')
      );

      // Mock upstream Vite/frontend dev server on loopback
      const upstreamServer = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/' || url.pathname === '/index.html') {
            return new Response(
              '<!doctype html><html><head><title>Tauri App</title></head><body><h1>Hello</h1></body></html>',
              { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
            );
          }
          return new Response('Not Found', { status: 404 });
        },
      });

      const upstreamDevUrl = `http://127.0.0.1:${upstreamServer.port}`;
      fs.mkdirSync(path.join(projectDir, 'src-tauri', 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'tauri.conf.json'),
        JSON.stringify(
          {
            productName: 'AdapterDemo',
            identifier: 'dev.openpeach.adapterdemo',
            build: {
              devUrl: upstreamDevUrl,
            },
            app: {
              windows: [
                {
                  label: 'main',
                  title: 'Adapter Demo Window',
                  width: 1024,
                  height: 700,
                },
              ],
            },
          },
          null,
          2
        ),
        'utf8'
      );
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'Cargo.toml'),
        `[package]
name = "adapter-demo"
version = "0.1.0"
edition = "2021"

[dependencies]
tauri = "2"
`,
        'utf8'
      );
      const libRsPath = path.join(projectDir, 'src-tauri', 'src', 'lib.rs');
      fs.writeFileSync(
        libRsPath,
        `#[tauri::command]
fn greet(name: String) -> String {
    format!("Hello, {}!", name)
}

#[tauri::command]
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

pub fn run() {
    let _ = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![greet, add]);
}
`,
        'utf8'
      );

      const filesBefore = listFilesRecursive(projectDir);
      const openpeachPort = 43210;
      const adapter = createTauriProjectAdapter(projectDir, {
        cacheBaseDir,
        watch: true,
        debounceMs: 120,
      }) as TauriProjectAdapter;

      const messages: ServerStreamMessage[] = [];
      const unsub = adapter.onMessage((msg) => messages.push(msg));

      try {
        await adapter.start({
          projectDir,
          device: resolveDevicePreset('macos-desktop'),
          hmr: true,
          openpeachPort,
        });

        const proxyUrl = adapter.getProxyUrl()!;
        const proxyOrigin = adapter.getProxyOrigin()!;
        expect(proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

        // Fetch proxied HTML and extract injected shim + session token
        const htmlRes = await fetch(proxyUrl);
        expect(htmlRes.status).toBe(200);
        const html = await htmlRes.text();
        expect(html).toContain('<script data-openpeach-tauri-shim="true">');
        expect(html).toContain('window.__TAURI_INTERNALS__');
        expect(html).toContain('window.__TAURI_EVENT_PLUGIN_INTERNALS__');

        const tokenMatch = /"ipcToken":"([a-f0-9]{64})"/.exec(html);
        expect(tokenMatch).not.toBeNull();
        const ipcToken = tokenMatch![1]!;

        // Verify getRunConfig() exposes metadata and NEVER leaks ipcToken
        const runConfig = adapter.getRunConfig();
        expect(runConfig.framework).toBe('tauri');
        expect(runConfig.renderMode).toBe('webview');
        expect(runConfig.tauriProxyUrl).toBe(proxyUrl);
        expect(runConfig.webviewUrl).toBe(proxyUrl);
        expect(runConfig.devUrl).toBe(upstreamDevUrl);
        expect(runConfig.windowTitle).toBe('Adapter Demo Window');
        expect(runConfig.initialViewport).toEqual({ width: 1024, height: 700 });
        expect(runConfig.commands).toEqual(['greet', 'add']);
        expect(JSON.stringify(runConfig)).not.toContain(ipcToken);
        expect('ipcToken' in runConfig).toBe(false);

        const invokeUrl = `http://127.0.0.1:${openpeachPort}/api/tauri/invoke`;

        // 1. OPTIONS CORS preflight: valid Host + Origin -> 204 with explicit ACAO
        const okPreflight = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'OPTIONS',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
            },
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(okPreflight?.status).toBe(204);
        expect(okPreflight?.headers.get('access-control-allow-origin')).toBe(proxyOrigin);
        expect(okPreflight?.headers.get('access-control-allow-headers')).toContain(
          'X-OpenPeach-Tauri-Token'
        );

        // 2. OPTIONS with bad Origin -> 403
        const badOriginPreflight = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'OPTIONS',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: 'http://evil.example:9999',
            },
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(badOriginPreflight?.status).toBe(403);

        // 3. POST missing token -> 403
        const noTokenRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'greet', args: { name: 'Attacker' } }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(noTokenRes?.status).toBe(403);

        // 4. POST wrong token -> 403
        const wrongTokenRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': '0'.repeat(64),
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'greet', args: { name: 'Attacker' } }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(wrongTokenRes?.status).toBe(403);

        // 5. POST bad Host (DNS rebinding) -> 403
        const badHostRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `rebind.evil.test:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'greet', args: { name: 'Attacker' } }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(badHostRes?.status).toBe(403);

        // 6. Authenticated POST invoke() -> real Rust greet() and add()
        const greetRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'greet', args: { name: 'OpenPeach' } }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(greetRes?.status).toBe(200);
        expect(greetRes?.headers.get('access-control-allow-origin')).toBe(proxyOrigin);
        expect(await greetRes?.json()).toEqual({ ok: true, result: 'Hello, OpenPeach!' });

        const addRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'add', args: { a: 19, b: 23 } }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(addRes?.status).toBe(200);
        expect(await addRes?.json()).toEqual({ ok: true, result: 42 });

        // 7. Unknown Rust command -> 400 structured error
        const unknownRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'does_not_exist', args: {} }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(unknownRes?.status).toBe(400);
        const unknownJson = (await unknownRes?.json()) as { ok: boolean; phase: string; error: string };
        expect(unknownJson.ok).toBe(false);
        expect(unknownJson.phase).toBe('ipc');

        // 8. plugin:event|emit broadcasts TauriIpcEventMessage
        const emitRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              cmd: 'plugin:event|emit',
              args: { event: 'demo://ready', payload: { ok: true }, windowLabel: 'main' },
            }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(emitRes?.status).toBe(200);
        const ipcEvent = messages.find(
          (m): m is TauriIpcEventMessage => m.type === 'tauri_ipc_event' && m.event === 'demo://ready'
        );
        expect(ipcEvent).toBeDefined();
        expect(ipcEvent?.payload).toEqual({ ok: true });

        // 9. /api/tauri/commands returns discovered metadata
        const cmdsRes = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/commands`, {
            method: 'GET',
            headers: { Host: `127.0.0.1:${openpeachPort}` },
          }),
          '/api/tauri/commands',
          new URLSearchParams()
        );
        expect(cmdsRes?.status).toBe(200);
        const cmdsJson = (await cmdsRes?.json()) as { ok: boolean; commands: Array<{ name: string }> };
        expect(cmdsJson.commands.map((c) => c.name)).toEqual(['greet', 'add']);

        // 10. /api/tauri/asset confinement (valid file, traversal 403, symlink escape 403, bad Host 403)
        const okAsset = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/asset?path=assets/hello.txt`, {
            method: 'GET',
            headers: { Host: `127.0.0.1:${openpeachPort}` },
          }),
          '/api/tauri/asset',
          new URLSearchParams({ path: 'assets/hello.txt' })
        );
        expect(okAsset?.status).toBe(200);
        expect(await okAsset?.text()).toBe('ASSET_OK_CONTENT');

        const traversalAsset = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/asset?path=../../etc/passwd`, {
            method: 'GET',
            headers: { Host: `127.0.0.1:${openpeachPort}` },
          }),
          '/api/tauri/asset',
          new URLSearchParams({ path: '../../etc/passwd' })
        );
        expect(traversalAsset?.status).toBe(403);

        const symlinkAsset = await adapter.handleHttp(
          new Request(
            `http://127.0.0.1:${openpeachPort}/api/tauri/asset?path=assets/escape-link.txt`,
            {
              method: 'GET',
              headers: { Host: `127.0.0.1:${openpeachPort}` },
            }
          ),
          '/api/tauri/asset',
          new URLSearchParams({ path: 'assets/escape-link.txt' })
        );
        expect(symlinkAsset?.status).toBe(403);

        const badHostAsset = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/asset?path=assets/hello.txt`, {
            method: 'GET',
            headers: { Host: `evil.test:${openpeachPort}` },
          }),
          '/api/tauri/asset',
          new URLSearchParams({ path: 'assets/hello.txt' })
        );
        expect(badHostAsset?.status).toBe(403);

        // 11. Unmatched route returns null
        const unmatched = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/unknown`),
          '/api/unknown',
          new URLSearchParams()
        );
        expect(unmatched).toBeNull();

        // 12. Live Rust edit -> tauri_reload broadcast + updated invoke() output
        const sidecarPidBefore = adapter.getRustProxy()!.getActivePid()!;
        expect(sidecarPidBefore).toBeGreaterThan(0);

        fs.writeFileSync(
          libRsPath,
          `#[tauri::command]
fn greet(name: String) -> String {
    format!("Reloaded, {}!", name)
}

#[tauri::command]
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

pub fn run() {
    let _ = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![greet, add]);
}
`,
          'utf8'
        );

        const reloadMsg = await waitForMessage(
          messages,
          (m): m is TauriReloadMessage => m.type === 'tauri_reload' && m.version >= 2,
          60_000
        );
        expect(reloadMsg.commands).toEqual(['greet', 'add']);

        const reloadedGreetRes = await adapter.handleHttp(
          new Request(invokeUrl, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'greet', args: { name: 'HMR' } }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(reloadedGreetRes?.status).toBe(200);
        expect(await reloadedGreetRes?.json()).toEqual({ ok: true, result: 'Reloaded, HMR!' });

        // 13. Zero mutation of user project directory
        const filesAfter = listFilesRecursive(projectDir);
        expect(filesAfter).toEqual(filesBefore);

        const finalSidecarPid = adapter.getRustProxy()!.getActivePid()!;
        unsub();
        await adapter.stop();

        // Verify zero stray processes remain
        expect(isPidAlive(finalSidecarPid)).toBe(false);
        expect(isPidAlive(sidecarPidBefore)).toBe(false);
      } finally {
        unsub();
        await adapter.stop();
        upstreamServer.stop(true);
      }
    },
    120_000
  );

  test(
    'carries real cargo failure reason in 503 response and startup warning when sidecar fails in fallback mode',
    async () => {
      const projectDir = makeTempDir('op-tauri-503-reason-');
      const cacheDir = makeTempDir('op-tauri-503-cache-');
      const srcDir = path.join(projectDir, 'src-tauri', 'src');
      const distDir = path.join(projectDir, 'dist');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(path.join(distDir, 'index.html'), '<html><head></head><body>ok</body></html>', 'utf8');
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'tauri.conf.json'),
        JSON.stringify({
          productName: 'BrokenRustApp',
          build: { frontendDist: '../dist' },
        }),
        'utf8'
      );
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'Cargo.toml'),
        '[package]\nname = "broken_rust"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ntauri = "2"\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(srcDir, 'lib.rs'),
        '#[tauri::command]\npub fn broken() -> i32 { "not_an_int" }\n',
        'utf8'
      );

      const openpeachPort = 43211;
      const missingCargoPath = path.join(cacheDir, 'nonexistent-cargo');
      const adapter = new TauriProjectAdapter(projectDir, {
        cacheBaseDir: cacheDir,
        watch: false,
        allowRustProxyFallback: true,
        cargoBin: missingCargoPath,
      });

      try {
        await adapter.start({
          projectDir,
          device: resolveDevicePreset('macos-desktop'),
          hmr: false,
          openpeachPort,
        });

        expect(adapter.getRustProxy()).toBeNull();
        expect(adapter.getRustProxyUnavailableReason()).toContain('Rust toolchain binary "cargo" not found');
        expect(adapter.getStartupWarning()).toContain('Rust toolchain binary "cargo" not found');

        const proxyUrl = adapter.getProxyUrl()!;
        const proxyOrigin = adapter.getProxyOrigin()!;
        const html = await (await fetch(proxyUrl)).text();
        const tokenMatch = /"ipcToken":"([a-f0-9]{64})"/.exec(html);
        expect(tokenMatch).not.toBeNull();
        const ipcToken = tokenMatch![1]!;

        const res = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/invoke`, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'broken', args: {} }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(res?.status).toBe(503);
        const body = (await res?.json()) as { ok: boolean; phase: string; error: string };
        expect(body.ok).toBe(false);
        expect(body.phase).toBe('ipc');
        expect(body.error).toContain('Tauri Rust backend sidecar is not running:');
        expect(body.error).toContain('Rust toolchain binary "cargo" not found');
      } finally {
        await adapter.stop();
      }
    },
    30_000
  );

  test(
    'waits for in-flight sidecar ready signal with bounded timeout when /api/tauri/invoke arrives during startup',
    async () => {
      const projectDir = makeTempDir('op-tauri-ready-wait-');
      const cacheDir = makeTempDir('op-tauri-ready-cache-');
      const srcDir = path.join(projectDir, 'src-tauri', 'src');
      const distDir = path.join(projectDir, 'dist');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(path.join(distDir, 'index.html'), '<html><head></head><body>ok</body></html>', 'utf8');
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'tauri.conf.json'),
        JSON.stringify({
          productName: 'ReadyWaitApp',
          build: { frontendDist: '../dist' },
        }),
        'utf8'
      );
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'Cargo.toml'),
        '[package]\nname = "ready_wait"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ntauri = "2"\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(srcDir, 'lib.rs'),
        '#[tauri::command]\npub fn ping() -> String { "pong".to_string() }\n',
        'utf8'
      );

      // Slow stub cargo that sleeps 500ms and exits 1 so we can deterministically test bounded wait timeout
      const slowCargoPath = path.join(cacheDir, 'slow-cargo.sh');
      fs.writeFileSync(slowCargoPath, '#!/bin/sh\nsleep 0.5\necho "slow-cargo-failed" >&2\nexit 1\n', 'utf8');
      fs.chmodSync(slowCargoPath, 0o755);

      const openpeachPort = 43212;
      const adapter = new TauriProjectAdapter(projectDir, {
        cacheBaseDir: cacheDir,
        watch: false,
        allowRustProxyFallback: true,
        cargoBin: slowCargoPath,
        invokeReadyTimeoutMs: 80,
      });

      const startPromise = adapter.start({
        projectDir,
        device: resolveDevicePreset('macos-desktop'),
        hmr: false,
        openpeachPort,
      });

      try {
        // Wait until devSupervisor is bound (proxyUrl is available) while rustProxy is still starting
        const deadline = Date.now() + 5_000;
        while (!adapter.getProxyUrl() && Date.now() < deadline) {
          await Bun.sleep(10);
        }
        const proxyUrl = adapter.getProxyUrl()!;
        const proxyOrigin = adapter.getProxyOrigin()!;
        const html = await (await fetch(proxyUrl)).text();
        const ipcToken = /"ipcToken":"([a-f0-9]{64})"/.exec(html)![1]!;

        const earlyRes = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/invoke`, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'ping', args: {} }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(earlyRes?.status).toBe(503);
        const earlyBody = (await earlyRes?.json()) as { ok: boolean; error: string };
        expect(earlyBody.ok).toBe(false);
        expect(earlyBody.error).toContain('still starting (timed out after 80ms waiting for ready signal)');

        await startPromise;
        // Once startup settles with failure, 503 carries the real cargo error reason
        const afterRes = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/invoke`, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'ping', args: {} }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(afterRes?.status).toBe(503);
        const afterBody = (await afterRes?.json()) as { ok: boolean; error: string };
        expect(afterBody.error).toContain('slow-cargo-failed');
      } finally {
        await startPromise.catch(() => {});
        await adapter.stop();
      }
    },
    30_000
  );

  test(
    'respects PATH cargo wrapper exiting 64 over CARGO_HOME and returns 503 + startup warning with wrapper stderr',
    async () => {
      const projectDir = makeTempDir('op-tauri-wrapper64-');
      const cacheDir = makeTempDir('op-tauri-wrapper64-cache-');
      const envRoot = makeTempDir('op-tauri-wrapper64-env-');
      const pathBinDir = path.join(envRoot, 'path-bin');
      const cargoHomeDir = path.join(envRoot, 'cargo-home');
      const cargoHomeBin = path.join(cargoHomeDir, 'bin');
      const srcDir = path.join(projectDir, 'src-tauri', 'src');
      const distDir = path.join(projectDir, 'dist');
      fs.mkdirSync(pathBinDir, { recursive: true });
      fs.mkdirSync(cargoHomeBin, { recursive: true });
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(path.join(distDir, 'index.html'), '<html><head></head><body>ok</body></html>', 'utf8');
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'tauri.conf.json'),
        JSON.stringify({
          productName: 'Wrapper64App',
          build: { frontendDist: '../dist' },
        }),
        'utf8'
      );
      fs.writeFileSync(
        path.join(projectDir, 'src-tauri', 'Cargo.toml'),
        '[package]\nname = "wrapper64"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ntauri = "2"\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(srcDir, 'lib.rs'),
        '#[tauri::command]\npub fn ping() -> String { "pong".to_string() }\n',
        'utf8'
      );

      const wrapperCargo = path.join(pathBinDir, 'cargo');
      fs.writeFileSync(
        wrapperCargo,
        '#!/bin/sh\necho "cargo build is blocked by policy wrapper (exit 64)" >&2\nexit 64\n',
        'utf8'
      );
      fs.chmodSync(wrapperCargo, 0o755);

      const cargoHomeCargo = path.join(cargoHomeBin, 'cargo');
      fs.writeFileSync(
        cargoHomeCargo,
        '#!/bin/sh\necho "CARGO_HOME cargo must not bypass PATH" >&2\nexit 1\n',
        'utf8'
      );
      fs.chmodSync(cargoHomeCargo, 0o755);

      const prevPath = process.env.PATH;
      const prevCargoHome = process.env.CARGO_HOME;
      process.env.PATH = `${pathBinDir}:/usr/bin:/bin`;
      process.env.CARGO_HOME = cargoHomeDir;

      const openpeachPort = 43213;
      const adapter = new TauriProjectAdapter(projectDir, {
        cacheBaseDir: cacheDir,
        watch: false,
        allowRustProxyFallback: true,
      });

      try {
        await adapter.start({
          projectDir,
          device: resolveDevicePreset('macos-desktop'),
          hmr: false,
          openpeachPort,
        });

        expect(adapter.getRustProxy()).toBeNull();
        expect(adapter.getRustProxyUnavailableReason()).toContain(
          'cargo build is blocked by policy wrapper (exit 64)'
        );
        expect(adapter.getStartupWarning()).toContain(
          'cargo build is blocked by policy wrapper (exit 64)'
        );

        const proxyUrl = adapter.getProxyUrl()!;
        const proxyOrigin = adapter.getProxyOrigin()!;
        const html = await (await fetch(proxyUrl)).text();
        const ipcToken = /"ipcToken":"([a-f0-9]{64})"/.exec(html)![1]!;

        const res = await adapter.handleHttp(
          new Request(`http://127.0.0.1:${openpeachPort}/api/tauri/invoke`, {
            method: 'POST',
            headers: {
              Host: `127.0.0.1:${openpeachPort}`,
              Origin: proxyOrigin,
              'X-OpenPeach-Tauri-Token': ipcToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ cmd: 'ping', args: {} }),
          }),
          '/api/tauri/invoke',
          new URLSearchParams()
        );
        expect(res?.status).toBe(503);
        const body = (await res?.json()) as { ok: boolean; phase: string; error: string };
        expect(body.ok).toBe(false);
        expect(body.phase).toBe('ipc');
        expect(body.error).toContain('Tauri Rust backend sidecar is not running:');
        expect(body.error).toContain('cargo build is blocked by policy wrapper (exit 64)');
        expect(body.error).not.toContain('CARGO_HOME cargo must not bypass PATH');
      } finally {
        if (prevPath === undefined) {
          delete process.env.PATH;
        } else {
          process.env.PATH = prevPath;
        }
        if (prevCargoHome === undefined) {
          delete process.env.CARGO_HOME;
        } else {
          process.env.CARGO_HOME = prevCargoHome;
        }
        await adapter.stop();
      }
    },
    30_000
  );
});
