import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HmrErrorMessage, TauriReloadMessage } from '../../streaming/src/protocol.ts';
import {
  assertLoopbackUrl,
  injectHeadScript,
  isLoopbackHost,
  resolveConfinedProjectAssetPath,
  serveTauriAssetRequest,
  TauriDevSupervisor,
  TauriSecurityError,
  validateLoopbackHostHeader,
  validateTauriIpcRequest,
} from '../src/dev-supervisor.ts';
import { resolveDefaultTauriCacheRoot, TauriRustProxy } from '../src/rust-proxy.ts';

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

async function waitForEvent<T extends TauriReloadMessage | HmrErrorMessage>(
  events: Array<TauriReloadMessage | HmrErrorMessage>,
  predicate: (e: TauriReloadMessage | HmrErrorMessage) => e is T,
  timeoutMs = 60_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const ev of events) {
      if (predicate(ev)) return ev;
    }
    await new Promise<void>((r) => setTimeout(r, 100));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for event. Received: ${JSON.stringify(events)}`
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tauri Loopback Security, Host/Origin/Token Validation & Path Confinement', () => {
  test('enforces strictly loopback devUrl (SSRF prevention)', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('LOCALHOST')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);

    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('example.com')).toBe(false);
    expect(isLoopbackHost('192.168.1.10')).toBe(false);
    expect(isLoopbackHost('169.254.169.254')).toBe(false);

    expect(assertLoopbackUrl('http://127.0.0.1:5173').hostname).toBe('127.0.0.1');
    expect(assertLoopbackUrl('http://localhost:1420').hostname).toBe('localhost');
    expect(assertLoopbackUrl('http://[::1]:5173').hostname).toBe('[::1]');

    expect(() => assertLoopbackUrl('http://example.com:5173')).toThrow(TauriSecurityError);
    expect(() => assertLoopbackUrl('http://169.254.169.254/latest/meta-data')).toThrow(
      TauriSecurityError
    );
    expect(() => assertLoopbackUrl('http://0.0.0.0:5173')).toThrow(TauriSecurityError);
    expect(() => assertLoopbackUrl('file:///etc/passwd')).toThrow(TauriSecurityError);
  });

  test('validates Host, Origin, and X-OpenPeach-Tauri-Token with explicit CORS origin', () => {
    const proxyOrigin = 'http://127.0.0.1:54321';
    const token = 'secret-session-nonce-123';
    const openpeachPort = 4321;

    expect(validateLoopbackHostHeader('127.0.0.1:4321', 4321)).toBe(true);
    expect(validateLoopbackHostHeader('localhost:4321', 4321)).toBe(true);
    expect(validateLoopbackHostHeader('127.0.0.1:9999', 4321)).toBe(false);
    expect(validateLoopbackHostHeader('evil.rebind.test:4321', 4321)).toBe(false);

    const validReq = new Request('http://127.0.0.1:4321/api/tauri/invoke', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4321',
        Origin: proxyOrigin,
        'X-OpenPeach-Tauri-Token': token,
      },
    });
    const ok = validateTauriIpcRequest(validReq, {
      openpeachPort,
      proxyOrigin,
      sessionToken: token,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.corsHeaders['Access-Control-Allow-Origin']).toBe(proxyOrigin);
      expect(ok.corsHeaders['Access-Control-Allow-Origin']).not.toBe('*');
    }

    // Bad Host (DNS rebinding)
    const badHostReq = new Request('http://127.0.0.1:4321/api/tauri/invoke', {
      method: 'POST',
      headers: {
        Host: 'attacker.example:4321',
        Origin: proxyOrigin,
        'X-OpenPeach-Tauri-Token': token,
      },
    });
    expect(
      validateTauriIpcRequest(badHostReq, { openpeachPort, proxyOrigin, sessionToken: token })
    ).toMatchObject({ ok: false, status: 403 });

    // Bad Origin
    const badOriginReq = new Request('http://127.0.0.1:4321/api/tauri/invoke', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4321',
        Origin: 'http://evil.local:54321',
        'X-OpenPeach-Tauri-Token': token,
      },
    });
    expect(
      validateTauriIpcRequest(badOriginReq, { openpeachPort, proxyOrigin, sessionToken: token })
    ).toMatchObject({ ok: false, status: 403 });

    // Missing / wrong token
    const badTokenReq = new Request('http://127.0.0.1:4321/api/tauri/invoke', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4321',
        Origin: proxyOrigin,
        'X-OpenPeach-Tauri-Token': 'wrong-token',
      },
    });
    expect(
      validateTauriIpcRequest(badTokenReq, { openpeachPort, proxyOrigin, sessionToken: token })
    ).toMatchObject({ ok: false, status: 403 });

    // Preflight OPTIONS (requireToken: false)
    const preflightReq = new Request('http://127.0.0.1:4321/api/tauri/invoke', {
      method: 'OPTIONS',
      headers: {
        Host: '127.0.0.1:4321',
        Origin: proxyOrigin,
      },
    });
    expect(
      validateTauriIpcRequest(preflightReq, {
        openpeachPort,
        proxyOrigin,
        sessionToken: token,
        requireToken: false,
      }).ok
    ).toBe(true);
  });

  test('confines /api/tauri/asset strictly inside project root via fs.realpathSync', async () => {
    const outerDir = makeTempDir('openpeach-tauri-outer-');
    const projectDir = path.join(outerDir, 'app');
    fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'assets', 'hello.txt'), 'safe-asset', 'utf8');
    fs.writeFileSync(path.join(outerDir, 'secret.txt'), 'top-secret', 'utf8');
    fs.symlinkSync(
      path.join(outerDir, 'secret.txt'),
      path.join(projectDir, 'assets', 'escape-link.txt')
    );

    // Legitimate asset
    const okPath = resolveConfinedProjectAssetPath(projectDir, 'assets/hello.txt');
    expect(okPath.ok).toBe(true);

    // Traversal `../`
    expect(resolveConfinedProjectAssetPath(projectDir, '../secret.txt')).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(resolveConfinedProjectAssetPath(projectDir, '../../etc/passwd')).toMatchObject({
      ok: false,
      status: 403,
    });

    // Symlink escape
    expect(resolveConfinedProjectAssetPath(projectDir, 'assets/escape-link.txt')).toMatchObject({
      ok: false,
      status: 403,
    });

    // HTTP handler test
    const okRes = serveTauriAssetRequest(
      new Request('http://127.0.0.1:4321/api/tauri/asset', {
        headers: { Host: '127.0.0.1:4321' },
      }),
      projectDir,
      'assets/hello.txt',
      4321
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe('safe-asset');

    const escapeRes = serveTauriAssetRequest(
      new Request('http://127.0.0.1:4321/api/tauri/asset', {
        headers: { Host: '127.0.0.1:4321' },
      }),
      projectDir,
      'assets/escape-link.txt',
      4321
    );
    expect(escapeRes.status).toBe(403);

    const badHostRes = serveTauriAssetRequest(
      new Request('http://127.0.0.1:4321/api/tauri/asset', {
        headers: { Host: 'evil.test:4321' },
      }),
      projectDir,
      'assets/hello.txt',
      4321
    );
    expect(badHostRes.status).toBe(403);
  });
});

describe('TauriDevSupervisor — Dedicated-Origin Proxy, HTML Injection, WS HMR & Process-Group Cleanup', () => {
  test('proxies HTTP with <head> shim injection and bidirectional WebSocket HMR passthrough', async () => {
    const projectDir = makeTempDir('openpeach-tauri-proxy-');
    let upstreamReceived: string[] = [];

    const upstreamServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
          const proto = req.headers.get('sec-websocket-protocol');
          const ok = srv.upgrade(req, {
            headers: proto ? { 'Sec-WebSocket-Protocol': proto.split(',')[0]!.trim() } : undefined,
          });
          return ok ? undefined : new Response('upgrade failed', { status: 500 });
        }
        if (url.pathname === '/') {
          return new Response(
            '<!doctype html><html><head><title>App</title></head><body><h1>Hello</h1></body></html>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
        if (url.pathname === '/src/main.js') {
          return new Response('console.log("app");', {
            headers: { 'Content-Type': 'application/javascript' },
          });
        }
        return new Response('not found', { status: 404 });
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ type: 'connected' }));
        },
        message(ws, msg) {
          const text = typeof msg === 'string' ? msg : new TextDecoder().decode(msg);
          upstreamReceived.push(text);
          ws.send(`echo:${text}`);
        },
      },
    });

    const supervisor = new TauriDevSupervisor({
      projectDir,
      devUrl: `http://127.0.0.1:${upstreamServer.port}`,
      injectScript: 'window.__TAURI_TEST_SHIM__ = "injected";',
    });

    try {
      const started = await supervisor.start();
      expect(supervisor.isAttachedToExistingDevServer).toBe(true);
      expect(started.proxyOrigin).toBe(`http://127.0.0.1:${started.proxyPort}`);

      // HTML gets <head> shim injection
      const htmlRes = await fetch(started.proxyUrl);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('<head>\n<script>window.__TAURI_TEST_SHIM__ = "injected";</script>');
      expect(html).toContain('<h1>Hello</h1>');

      // Non-HTML passes through untouched
      const jsRes = await fetch(`${started.proxyOrigin}/src/main.js`);
      expect(jsRes.status).toBe(200);
      expect(await jsRes.text()).toBe('console.log("app");');

      // Bidirectional WebSocket HMR passthrough (with vite-hmr subprotocol)
      const wsMessages: string[] = [];
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${started.proxyPort}/`, ['vite-hmr']);
        const timer = setTimeout(() => reject(new Error('WS timeout')), 5000);
        ws.addEventListener('open', () => {
          ws.send('hmr-ping');
        });
        ws.addEventListener('message', (ev) => {
          wsMessages.push(String(ev.data));
          if (wsMessages.includes('echo:hmr-ping') && wsMessages.some((m) => m.includes('connected'))) {
            clearTimeout(timer);
            ws.close();
            resolve();
          }
        });
        ws.addEventListener('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(upstreamReceived).toContain('hmr-ping');
    } finally {
      await supervisor.stop();
      upstreamServer.stop(true);
    }
  });

  test('supports static fallback when devUrl is omitted and rejects traversal with 403', async () => {
    const projectDir = makeTempDir('openpeach-tauri-static-');
    fs.mkdirSync(path.join(projectDir, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'dist', 'index.html'),
      '<html><head></head><body>Static Tauri</body></html>',
      'utf8'
    );

    const supervisor = new TauriDevSupervisor({
      projectDir,
      devUrl: null,
      frontendDist: 'dist',
      injectScript: '<script>window.__STATIC_SHIM__ = true;</script>',
    });

    try {
      const started = await supervisor.start();
      const res = await fetch(started.proxyUrl);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('window.__STATIC_SHIM__ = true;');
      expect(html).toContain('Static Tauri');

      // Traversal attempt via raw path
      const badRes = await fetch(`${started.proxyOrigin}/..%2F..%2Fetc%2Fpasswd`);
      expect(badRes.status).toBe(403);
    } finally {
      await supervisor.stop();
    }
  });

  test('spawns beforeDevCommand in POSIX process group and cleans up on stop()', async () => {
    const projectDir = makeTempDir('openpeach-tauri-spawn-');
    // Pick an ephemeral port by binding and immediately closing
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
    const freePort = probe.port;
    probe.stop(true);

    const serverScript = path.join(projectDir, 'dev-server.ts');
    fs.writeFileSync(
      serverScript,
      `Bun.serve({ hostname: '127.0.0.1', port: ${freePort}, fetch: () => new Response('<html><head></head><body>Spawned</body></html>', { headers: { 'Content-Type': 'text/html' } }) });\n`,
      'utf8'
    );

    const supervisor = new TauriDevSupervisor({
      projectDir,
      devUrl: `http://127.0.0.1:${freePort}`,
      beforeDevCommand: `bun run ${serverScript}`,
      injectScript: 'window.__SPAWNED__ = 1;',
      readyTimeoutMs: 15_000,
    });

    let devPid: number | null = null;
    try {
      const started = await supervisor.start();
      expect(supervisor.isAttachedToExistingDevServer).toBe(false);
      devPid = supervisor.spawnedDevPid;
      expect(devPid).toBeGreaterThan(0);

      const res = await fetch(started.proxyUrl);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('window.__SPAWNED__ = 1;');
      expect(html).toContain('Spawned');
    } finally {
      await supervisor.stop();
    }

    // Verify zero stray dev server process remains
    if (devPid) {
      await new Promise<void>((r) => setTimeout(r, 100));
      expect(isPidAlive(devPid)).toBe(false);
    }
  });

  test('injectHeadScript handles HTML with or without <head>', () => {
    expect(injectHeadScript('<html><head><title>X</title></head></html>', 'a=1;')).toContain(
      '<head>\n<script>a=1;</script>\n<title>X</title>'
    );
    expect(injectHeadScript('<html><body>Hi</body></html>', '<script>b=2;</script>')).toContain(
      '<head>\n<script>b=2;</script>\n</head>'
    );
  });
});

describe('TauriRustProxy — Real Cargo Build, Hot-Swap, Compile Error Recovery & Zero Project Mutation', () => {
  const sharedCacheBase = path.resolve(process.cwd(), '.omo', 'build-cache', 'tauri');

  test(
    'compiles real Rust #[tauri::command]s in scratch cache, hot-swaps on edit, recovers from compile error, and never mutates project dir',
    async () => {
      const projectDir = makeTempDir('openpeach-tauri-rust-lib-');
      const srcTauri = path.join(projectDir, 'src-tauri');
      const srcDir = path.join(srcTauri, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      fs.writeFileSync(
        path.join(srcTauri, 'tauri.conf.json'),
        JSON.stringify(
          {
            productName: 'TauriProxyTest',
            version: '0.1.0',
            identifier: 'com.openpeach.test',
            build: {
              devUrl: 'http://127.0.0.1:1420',
            },
            app: {
              windows: [{ title: 'TauriProxyTest', width: 800, height: 600 }],
            },
          },
          null,
          2
        ),
        'utf8'
      );

      fs.writeFileSync(
        path.join(srcTauri, 'Cargo.toml'),
        `[package]
name = "tauri-proxy-test"
version = "0.1.0"
edition = "2021"

[dependencies]
tauri = { version = "2", features = [] }
`,
        'utf8'
      );

      const initialLibRs = `#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello v1, {}!", name)
}

#[tauri::command]
pub async fn add_numbers(first_num: i32, second_num: i32) -> Result<i32, String> {
    if first_num < 0 {
        return Err("negative not allowed".to_string());
    }
    Ok(first_num + second_num)
}

#[tauri::command]
fn needs_handle(_app: tauri::AppHandle) -> String {
    "unreachable".to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![greet, add_numbers, needs_handle])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
`;
      const libRsPath = path.join(srcDir, 'lib.rs');
      fs.writeFileSync(libRsPath, initialLibRs, 'utf8');

      const snapshotBefore = listFilesRecursive(projectDir);
      const events: Array<TauriReloadMessage | HmrErrorMessage> = [];

      const proxy = new TauriRustProxy({
        projectDir,
        cacheBaseDir: sharedCacheBase,
        watch: true,
        debounceMs: 120,
        onEvent: (ev) => events.push(ev),
      });

      let sidecarPid: number | null = null;
      try {
        const started = await proxy.start();
        sidecarPid = proxy.getActivePid();
        expect(started.port).toBeGreaterThan(0);
        expect(started.commands).toContain('greet');
        expect(started.commands).toContain('add_numbers');
        expect(started.commands).toContain('needs_handle');
        expect(started.sharedTargetDir).toBe(path.join(sharedCacheBase, 'shared-target'));

        // Zero mutation of user project directory
        expect(listFilesRecursive(projectDir)).toEqual(snapshotBefore);

        // 1. Invoke private #[tauri::command] fn greet
        const greetV1 = await proxy.invoke('greet', { name: 'OpenPeach' });
        expect(greetV1).toEqual({ ok: true, result: 'Hello v1, OpenPeach!' });

        // 2. Invoke async Result command with camelCase JS arg names
        const sumRes = await proxy.invoke('add_numbers', { firstNum: 20, secondNum: 22 });
        expect(sumRes).toEqual({ ok: true, result: 42 });

        // 3. Result::Err returns structured phase: 'ipc' error
        const errRes = await proxy.invoke('add_numbers', { firstNum: -1, secondNum: 5 });
        expect(errRes.ok).toBe(false);
        if (!errRes.ok) {
          expect(errRes.phase).toBe('ipc');
          expect(errRes.error).toContain('negative not allowed');
        }

        // 4. Unsupported AppHandle param returns structured phase: 'ipc' diagnostic
        const handleRes = await proxy.invoke('needs_handle', {});
        expect(handleRes.ok).toBe(false);
        if (!handleRes.ok) {
          expect(handleRes.phase).toBe('ipc');
          expect(handleRes.error).toContain('unsupported Tauri runtime parameter');
        }

        // 5. Unknown command returns structured phase: 'ipc' error
        const unknownRes = await proxy.invoke('does_not_exist', {});
        expect(unknownRes.ok).toBe(false);
        if (!unknownRes.ok) {
          expect(unknownRes.phase).toBe('ipc');
          expect(unknownRes.error).toContain('Unknown Tauri command');
        }

        // 6. Edit lib.rs -> automatic debounced watch rebuild & live hot-swap
        events.length = 0;
        const v2LibRs = initialLibRs.replace('Hello v1, {}!', 'Hello v2, {}!');
        fs.writeFileSync(libRsPath, v2LibRs, 'utf8');

        const reloadEv = await waitForEvent(
          events,
          (e): e is TauriReloadMessage => e.type === 'tauri_reload'
        );
        expect(reloadEv.scope).toBe('rust');
        expect(reloadEv.version).toBeGreaterThanOrEqual(2);
        const newPid = proxy.getActivePid();
        expect(newPid).not.toBe(sidecarPid);
        // Previous sidecar PID should be dead
        if (sidecarPid) {
          await new Promise<void>((r) => setTimeout(r, 100));
          expect(isPidAlive(sidecarPid)).toBe(false);
        }
        sidecarPid = newPid;

        const greetV2 = await proxy.invoke('greet', { name: 'HMR' });
        expect(greetV2).toEqual({ ok: true, result: 'Hello v2, HMR!' });

        // 7. Inject Rust compile error -> hmr_error (phase: 'compile'), previous sidecar stays alive!
        events.length = 0;
        const brokenLibRs = v2LibRs.replace(
          'format!("Hello v2, {}!", name)',
          'let x: i32 = "not_an_int"; x'
        );
        fs.writeFileSync(libRsPath, brokenLibRs, 'utf8');

        const compileErr = await waitForEvent(
          events,
          (e): e is HmrErrorMessage => e.type === 'hmr_error'
        );
        expect(compileErr.phase).toBe('compile');
        expect(compileErr.error.length).toBeGreaterThan(0);

        // Previous healthy sidecar must STILL answer invoke()!
        const stillHealthy = await proxy.invoke('greet', { name: 'Resilient' });
        expect(stillHealthy).toEqual({ ok: true, result: 'Hello v2, Resilient!' });

        // 8. Fix compile error -> recovers with tauri_reload and v3 output
        events.length = 0;
        const v3LibRs = initialLibRs.replace('Hello v1, {}!', 'Hello v3, {}!');
        fs.writeFileSync(libRsPath, v3LibRs, 'utf8');

        const recovered = await waitForEvent(
          events,
          (e): e is TauriReloadMessage => e.type === 'tauri_reload'
        );
        expect(recovered.scope).toBe('rust');
        sidecarPid = proxy.getActivePid();

        const greetV3 = await proxy.invoke('greet', { name: 'Recovered' });
        expect(greetV3).toEqual({ ok: true, result: 'Hello v3, Recovered!' });

        // Still zero mutation in user project directory
        expect(listFilesRecursive(projectDir)).toEqual(snapshotBefore);
      } finally {
        await proxy.stop();
      }

      // Verify zero stray Rust sidecar process remains after stop()
      if (sidecarPid) {
        await new Promise<void>((r) => setTimeout(r, 100));
        expect(isPidAlive(sidecarPid)).toBe(false);
      }
    },
    120_000
  );

  test(
    'supports bin-only src-tauri/src/main.rs Tauri crates without lib.rs',
    async () => {
      const projectDir = makeTempDir('openpeach-tauri-rust-bin-');
      const srcTauri = path.join(projectDir, 'src-tauri');
      const srcDir = path.join(srcTauri, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      fs.writeFileSync(
        path.join(srcTauri, 'tauri.conf.json'),
        JSON.stringify({
          productName: 'BinOnlyApp',
          build: { devUrl: 'http://127.0.0.1:1420' },
        }),
        'utf8'
      );

      fs.writeFileSync(
        path.join(srcTauri, 'Cargo.toml'),
        `[package]
name = "bin-only-app"
version = "0.1.0"
edition = "2021"

[dependencies]
tauri = "2"
`,
        'utf8'
      );

      fs.writeFileSync(
        path.join(srcDir, 'main.rs'),
        `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[tauri::command]
fn ping(msg: String) -> String {
    format!("pong:{}", msg)
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![ping])
        .run(tauri::generate_context!())
        .expect("error running app");
}
`,
        'utf8'
      );

      const proxy = new TauriRustProxy({
        projectDir,
        cacheBaseDir: sharedCacheBase,
        watch: false,
      });

      let pid: number | null = null;
      try {
        await proxy.start();
        pid = proxy.getActivePid();
        const res = await proxy.invoke('ping', { msg: 'ok' });
        expect(res).toEqual({ ok: true, result: 'pong:ok' });
      } finally {
        await proxy.stop();
      }

      if (pid) {
        await new Promise<void>((r) => setTimeout(r, 100));
        expect(isPidAlive(pid)).toBe(false);
      }
    },
    120_000
  );

  test('anchors default cache root outside user projectDir and rejects in-project cacheBaseDir', () => {
    const projectDir = makeTempDir('op-tauri-guardrail-');
    const defaultRoot = resolveDefaultTauriCacheRoot();
    expect(defaultRoot.endsWith(path.join('.omo', 'build-cache', 'tauri'))).toBe(true);
    expect(defaultRoot.startsWith(projectDir + path.sep)).toBe(false);

    expect(
      () =>
        new TauriRustProxy({
          projectDir,
          cacheBaseDir: path.join(projectDir, '.omo', 'build-cache', 'tauri'),
        })
    ).toThrow(/Refusing to write Tauri build cache inside user project directory/);

    expect(
      () =>
        new TauriRustProxy({
          projectDir,
          cacheBaseDir: projectDir,
        })
    ).toThrow(/Refusing to write Tauri build cache inside user project directory/);
  });
});
